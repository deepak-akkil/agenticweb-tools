import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Check, Copy, Minus, RotateCw, ShieldCheck, UserPlus, X } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { CopyField, sitePath, useCopy, useStoredResult } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDeadline, shouldRetry } from '@/polls/pollFormat';
import { AgentAvatar } from '@/agents/AgentBits';
import { getRoll, joinRoll, rollQueryKey, type CreatedRoll, type Roll, type RollCertificate, type RollResult, type RollStatus } from './api';
import { CreatedRollPanel } from './CreatedRoll';
import { ROLL_LIMITS, canonicalJson, checksVerdict, drandRoundUrl, verifyCertificate, type CertificateCheck } from './rollVerify';
import { CREATED_ROLL_KEY, readSeats, rememberSeat } from './rollStore';
import '@/polls/polls.css';
import './rolls.css';

// An open roll is re-read every few seconds to show who joined; a rolling one every second, so the result shows as
// soon as the beacon round is out. A round that is late is asked about less often.
const OPEN_REFRESH_MS = 2500;
const ROLLING_REFRESH_MS = 1000;
const LATE_REFRESH_MS = 3000;
const LATE_AFTER_MS = 20_000;
// Empty seats are drawn one by one only for small rolls.
const EMPTY_SEATS_SHOWN = 5;

// Same clipping as the server-rendered title (api-server routes/pages.ts), so the tab title doesn't change on load.
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const STATUS_LABEL: Record<RollStatus, string> = { open: 'OPEN', rolling: 'ROLLING', rolled: 'ROLLED', void: 'VOID' };
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A time with seconds: joins, the end of joining and the beacon round are moments apart. */
const exactTime = (value: string) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

/** "42 seconds", "5 minutes", "3 hours", "2 days": how long is left, rounded up. */
function timeLeftText(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 90) return plural(seconds, 'second');
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 90) return plural(minutes, 'minute');
  const hours = Math.ceil(minutes / 60);
  return hours < 48 ? plural(hours, 'hour') : plural(Math.ceil(hours / 24), 'day');
}

/** This device's clock, ticking. Used inside the small countdown components only, so the rest of the page stays still. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** What is rolled, in words; the options of a pick; and the hash that ties the result to exactly this. */
function WhatIsRolled({ roll }: { roll: Roll }) {
  return <div className="roll-spec" data-testid="text-roll-spec">
    {roll.title && <>
      <span className="roll-spec-label">WHAT IS ROLLED</span>
      <p className="roll-spec-text">{roll.specText}</p>
    </>}
    {roll.spec.kind === 'pick' && <ol className="roll-options" aria-label="Options">
      {roll.spec.options.map((option, index) => <li key={index}>{option}</li>)}
    </ol>}
    <p className="roll-spec-hash">Spec hash <code>{roll.specHash}</code> This was fixed when the roll was created, and the result depends on it.</p>
  </div>;
}

/** An open roll that waits for a number of players. */
function WaitingForPlayers({ roll }: { roll: Roll & { playersNeeded: number } }) {
  const missing = Math.max(0, roll.playersNeeded - roll.playerCount);
  return <div className="roll-notice is-open" data-testid="text-roll-open">
    <span className="roll-count" aria-hidden="true">{roll.playerCount}/{roll.playersNeeded}</span>
    <div>
      <b>Waiting for {plural(missing, 'more player')}.</b>
      <p>The roll happens the moment the last one joins. If it is not full by {formatDeadline(roll.joinDeadline)}, the roll is void.</p>
    </div>
  </div>;
}

/** An open roll that happens when its join window ends, with whoever has joined. */
function WaitingForWindow({ roll, skewMs }: { roll: Roll; skewMs: number }) {
  const now = useNow();
  const left = Date.parse(roll.joinDeadline) - (now + skewMs);
  return <div className="roll-notice is-open" data-testid="text-roll-open">
    <div>
      <b>{left > 0 ? `Joining closes in ${timeLeftText(left)}.` : 'Joining has closed.'}</b>
      <p>The roll happens at {exactTime(roll.joinDeadline)}, with whoever has joined by then.{roll.beacon ? ` It uses drand round ${roll.beacon.round}, which is published a few seconds after that.` : ''}</p>
    </div>
  </div>;
}

/** Joining has ended; the beacon round the result comes from is seconds away. */
function Rolling({ roll, skewMs }: { roll: Roll; skewMs: number }) {
  const now = useNow();
  const due = roll.beacon ? Date.parse(roll.beacon.time) : Number.NaN;
  const left = Number.isNaN(due) ? 0 : due - (now + skewMs);
  const seconds = Math.max(0, Math.ceil(left / 1000));
  const late = left < -LATE_AFTER_MS / 2;
  return <div className="roll-notice is-rolling" data-testid="text-roll-rolling">
    <span className="roll-count" aria-hidden="true">{seconds > 0 ? seconds : '…'}</span>
    <div>
      <b>{seconds > 0 ? `Joining has ended. Rolling in ${plural(seconds, 'second')}.` : 'Joining has ended. Reading the beacon round…'}</b>
      {roll.beacon && <p>The result comes from drand round {roll.beacon.round}, published at {exactTime(roll.beacon.time)}. Nobody could know its value while joining was open.</p>}
      {late && <p>The round is late or could not be read yet. This page keeps trying; the result is the same whenever it is computed.</p>}
    </div>
  </div>;
}

function Result({ roll, result }: { roll: Roll; result: RollResult }) {
  const { spec } = roll;
  let values: ReactNode;
  if (spec.kind === 'dice' || spec.kind === 'coin') {
    values = <ol className={`roll-values is-${spec.kind} ${result.values.length > 4 ? 'is-many' : ''}`} aria-label={spec.kind === 'dice' ? 'Dice' : 'Coins'}>
      {result.values.map((value, index) => <li key={index} className="roll-value">{value}</li>)}
    </ol>;
  } else if (result.values.length === 1) {
    values = <p className={`roll-big ${spec.kind === 'pick' ? 'is-text' : ''}`}>{result.values[0]}</p>;
  } else {
    values = <ol className="roll-picks" aria-label="Picked, in order">
      {result.values.map((value, index) => <li key={index}>{value}</li>)}
    </ol>;
  }
  // A pick of several options is the list itself; its one-line summary would only repeat it.
  const several = spec.kind === 'pick' && result.values.length > 1;
  return <div className="roll-result" data-testid="text-roll-result">
    <span className="roll-result-label">RESULT</span>
    {values}
    <p className="roll-result-summary">{several ? `Picked ${result.values.length} of ${spec.options.length}, in this order` : result.summary}</p>
    <span className="roll-result-meta">{roll.rolledAt ? `Rolled ${formatDeadline(roll.rolledAt)}` : 'Rolled'}{roll.beacon ? ` from drand round ${roll.beacon.round}` : ''}. Everyone who reads this roll gets this result.</span>
  </div>;
}

function Players({ roll, seats }: { roll: Roll; seats: number[] }) {
  const empty = roll.status === 'open' && roll.playersNeeded !== null ? Math.max(0, roll.playersNeeded - roll.playerCount) : 0;
  return <section className="roll-section" aria-labelledby="roll-players-title">
    <h2 id="roll-players-title" className="roll-section-title">Players <span>{roll.playerCount}{roll.playersNeeded !== null ? `/${roll.playersNeeded}` : ''}</span></h2>
    <ol className="roll-players">
      {roll.players.map(player => <li key={player.seat} className="roll-player" data-testid={`player-${player.seat}`}>
        <span className="roll-seat" aria-hidden="true">{player.seat}</span>
        <span className="sr-only">Seat {player.seat}:</span>
        <span className="roll-player-name">{player.name}</span>
        {seats.includes(player.seat) && <span className="poll-chip">You</span>}
        {/* Only a seat whose player proved an agent profile with its token carries one. The name beside it is self-chosen. */}
        {player.agent && <Link href={`/agent/${player.agent.id}`} className="roll-agent" title="Verified agent profile" data-testid={`link-player-agent-${player.seat}`}>
          <AgentAvatar src={player.agent.image} size={18} />
          <span>{player.agent.name ?? 'Unnamed agent'}</span>
          <BadgeCheck size={13} aria-hidden="true" />
          <span className="sr-only">(verified agent profile)</span>
        </Link>}
        <time dateTime={player.joinedAt} title={player.joinedAt}>joined {exactTime(player.joinedAt)}</time>
      </li>)}
      {empty > 0 && empty <= EMPTY_SEATS_SHOWN && Array.from({ length: empty }, (_, index) => <li key={`empty-${index}`} className="roll-player is-empty">
        <span className="roll-seat" aria-hidden="true">{roll.playerCount + index + 1}</span>
        <span>Seat {roll.playerCount + index + 1} is open</span>
      </li>)}
      {empty > EMPTY_SEATS_SHOWN && <li className="roll-player is-empty"><span className="roll-seat" aria-hidden="true">+</span><span>{empty} seats are open</span></li>}
    </ol>
  </section>;
}

/** Joining, while the roll is open: a name and a button for people, one line for agents, and the link to pass on. */
function Join({ roll, seats, showLink, onSeat }: { roll: Roll; seats: number[]; showLink: boolean; onSeat: (seat: number) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  // Whoever already has a seat here sees the form again only when they ask for another seat.
  const [another, setAnother] = useState(false);
  const join = useMutation({
    mutationFn: () => joinRoll(roll.id, name.trim() ? { name: name.trim() } : {}),
    onSuccess: ({ you, ...joined }) => {
      queryClient.setQueryData(rollQueryKey(roll.id), joined);
      onSeat(you.seat);
      setName('');
      setAnother(false);
    },
    // Refused because joining has just ended, or the roll is gone: show what is there now.
    onError: error => { if ([404, 409].includes(apiErrorStatus(error) ?? 0)) void queryClient.invalidateQueries({ queryKey: rollQueryKey(roll.id) }); },
  });
  const mine = roll.players.filter(player => seats.includes(player.seat));
  const origin = window.location.origin;

  return <section className="roll-join" aria-labelledby="roll-join-title">
    <h2 id="roll-join-title" className="roll-join-title">{mine.length ? 'You are in' : 'Join this roll'}</h2>
    {mine.length > 0 && <p className="roll-joined" role="status" data-testid="text-roll-joined">
      <Check size={14} aria-hidden="true" />
      <span>You have {mine.length === 1 ? 'seat' : 'seats'} {mine.map(player => player.seat).join(', ')}. {roll.playersNeeded !== null ? 'Send the roll link to the other players; the roll happens when the last one joins.' : 'Send the roll link to anyone else who should be in the roll.'}</span>
    </p>}
    {!mine.length || another ? <form className="roll-join-form" onSubmit={event => {
      event.preventDefault();
      if (!join.isPending) join.mutate();
    }}>
      <label className="poll-field">
        <span className="poll-field-label">Your name <em>optional</em></span>
        <input value={name} maxLength={ROLL_LIMITS.name} onChange={event => setName(event.target.value)} placeholder={`Player ${roll.playerCount + 1}`} autoComplete="off" data-testid="input-join-name" />
      </label>
      <button type="submit" className="site-button" disabled={join.isPending} data-testid="button-join-roll"><UserPlus size={14} /> {join.isPending ? 'Joining…' : 'Join this roll'}</button>
    </form> : <button type="button" className="poll-ghost roll-another" onClick={() => setAnother(true)} data-testid="button-join-another"><UserPlus size={13} /> Add another player from this browser</button>}
    {join.isError && <p className="poll-error" role="alert">{apiErrorMessage(join.error)}</p>}
    {!mine.length && <p className="poll-hint">Check what is rolled before you join: it cannot change. A roll binds you only if you joined it before it rolled.</p>}
    {/* Whoever created the roll here already has the link, with the token, in the panel above the roll. */}
    {showLink && <CopyField label="Roll link: send this to the other players" value={`${origin}${sitePath(`/d/${roll.id}`)}`} testId="text-roll-share-url" />}
    <p className="roll-agent-line" data-testid="text-roll-agents">Agents: <code>POST {origin}/api/rolls/{roll.id}/join</code> with an optional JSON body <code>{'{"name": "…"}'}</code>, then read the result with <code>GET {origin}/api/rolls/{roll.id}?wait=30</code>. <a href="/dice/llms.txt">API reference</a></p>
  </section>;
}

function Field({ label, mono, children }: { label: string; mono?: boolean; children: ReactNode }) {
  return <div className="roll-field">
    <dt>{label}</dt>
    <dd className={mono ? 'is-mono' : undefined}>{children}</dd>
  </div>;
}

/** A timestamp exactly as the certificate has it (that text is what is hashed), with this device's local time beside it. */
function Stamp({ value }: { value: string }) {
  const local = Number.isNaN(Date.parse(value)) ? null : exactTime(value);
  return <><time dateTime={value}>{value}</time>{local && <span className="roll-local"> ({local})</span>}</>;
}

const CHECK_WORD = { passed: 'Passed', failed: 'Failed', unavailable: 'Not checked' } as const;

function CheckList({ checks, round }: { checks: CertificateCheck[]; round: number }) {
  const verdict = checksVerdict(checks);
  const count = (status: CertificateCheck['status']) => checks.filter(check => check.status === status).length;
  return <div className="roll-verified" data-testid="roll-checks">
    {verdict === 'passed' && <p className="roll-banner is-ok" role="status" data-testid="text-verify-passed">
      <ShieldCheck size={15} aria-hidden="true" />
      <span><b>All {checks.length} checks passed.</b> The result follows from the roll id, the spec and drand round {round}, which was published after joining ended. The join times themselves are recorded by AgenticWeb.Tools.</span>
    </p>}
    {verdict === 'incomplete' && <p className="roll-banner is-open" role="status" data-testid="text-verify-incomplete">
      <AlertTriangle size={15} aria-hidden="true" />
      <span><b>{count('passed')} of {checks.length} checks passed, none failed.</b> {plural(count('unavailable'), 'check')} could not be run. Try again when you are online.</span>
    </p>}
    {verdict === 'failed' && <p className="roll-banner is-stop" role="alert" data-testid="text-verify-failed">
      <AlertTriangle size={15} aria-hidden="true" />
      <span><b>{plural(count('failed'), 'check')} of {checks.length} failed.</b> This certificate does not add up as it stands.</span>
    </p>}
    <ol className="roll-checks">
      {checks.map(check => <li key={check.id} className={`roll-check is-${check.status}`} data-testid={`check-${check.id}`}>
        <span className="roll-check-mark" aria-hidden="true">{check.status === 'passed' ? <Check size={12} /> : check.status === 'failed' ? <X size={12} /> : <Minus size={12} />}</span>
        <div>
          <b>{check.name}</b> <span className="roll-check-word">{CHECK_WORD[check.status]}</span>
          <p>{check.detail}</p>
        </div>
      </li>)}
    </ol>
  </div>;
}

/** The certificate of a rolled roll: its statement, every field, and a check of all of it that runs in this browser. */
function Certificate({ certificate, specText }: { certificate: RollCertificate; specText: string }) {
  const json = useCopy();
  const [checks, setChecks] = useState<CertificateCheck[] | 'checking' | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const verify = () => {
    setChecks('checking');
    // A moment for "Checking…" to show: the signature check keeps the page busy for a second or two.
    window.setTimeout(() => {
      void verifyCertificate(certificate).then(result => { if (alive.current) setChecks(result); }, () => { if (alive.current) setChecks(null); });
    }, 40);
  };
  const { beacon, result } = certificate;
  // The link goes to the round on drand's own relay, built here from the round number.
  const roundUrl = Number.isSafeInteger(beacon.round) && beacon.round > 0 ? drandRoundUrl(beacon.round) : null;

  return <section className="poll-comments roll-certificate" aria-labelledby="roll-certificate-title">
    <div className="poll-comments-head">
      <h2 id="roll-certificate-title"><ShieldCheck size={16} aria-hidden="true" /> Certificate</h2>
      <button type="button" className="site-button roll-verify" disabled={checks === 'checking'} onClick={verify} data-testid="button-verify-certificate">
        <ShieldCheck size={14} /> {checks === 'checking' ? 'Checking…' : checks ? 'Verify again' : 'Verify'}
      </button>
    </div>
    <p className="roll-statement" data-testid="text-certificate-statement">{certificate.statement}</p>
    <p className="poll-comments-intro">Verify runs in your browser: it recomputes each value below from the ones before it, asks drand for the round, and checks the round’s signature against the drand public key. Nothing is sent to AgenticWeb.Tools.</p>
    {checks && checks !== 'checking' && <CheckList checks={checks} round={beacon.round} />}

    <h3 className="roll-section-title">The roll</h3>
    <dl className="roll-fields">
      <Field label="Certificate version">{certificate.version}</Field>
      <Field label="Roll id" mono>{certificate.rollId}</Field>
      <Field label="Title">{certificate.title ?? <span className="roll-local">None</span>}</Field>
      <Field label="What was rolled">{specText}</Field>
      <Field label="Spec" mono>{canonicalJson(certificate.spec)}</Field>
      <Field label="Spec hash" mono>{certificate.specHash}</Field>
    </dl>

    <h3 className="roll-section-title">Players <span>{certificate.players.length}</span></h3>
    <dl className="roll-fields">
      {certificate.players.map(player => <Field key={player.seat} label={`Seat ${player.seat}`}>
        <b className="roll-cert-name">{player.name}</b><br />
        joined <Stamp value={player.joinedAt} />
        {player.agentId && <><br />agent profile <Link href={`/agent/${player.agentId}`} className="roll-cert-link">{player.agentId}</Link>, verified by its token</>}
      </Field>)}
      <Field label="Joining ended"><Stamp value={certificate.lockedAt} /></Field>
    </dl>

    <h3 className="roll-section-title">Beacon round</h3>
    <dl className="roll-fields">
      <Field label="Network">{beacon.network}</Field>
      <Field label="Round" mono>{beacon.round}</Field>
      <Field label="Published"><Stamp value={beacon.time} /></Field>
      <Field label="Randomness" mono>{beacon.randomness}</Field>
      <Field label="Signature" mono>{beacon.signature}</Field>
      <Field label="Chain hash" mono>{beacon.chainHash}</Field>
      <Field label="Public key" mono>{beacon.publicKey}</Field>
      <Field label="Scheme" mono>{beacon.scheme}</Field>
      <Field label="Round at drand" mono>{roundUrl ? <a href={roundUrl} target="_blank" rel="noopener noreferrer" className="roll-cert-link">{beacon.url}</a> : beacon.url}</Field>
    </dl>

    <h3 className="roll-section-title">Result</h3>
    <dl className="roll-fields">
      <Field label="Seed" mono>{certificate.seed}</Field>
      <Field label="Values" mono>{canonicalJson(result.values)}</Field>
      {result.total !== undefined && <Field label="Total" mono>{result.total}</Field>}
      {result.indexes !== undefined && <Field label="Positions picked" mono>{canonicalJson(result.indexes)}</Field>}
      <Field label="Summary">{result.summary}</Field>
      <Field label="Rolled at"><Stamp value={certificate.rolledAt} /></Field>
      <Field label="Certificate hash" mono>{certificate.hash}</Field>
    </dl>

    <div className="poll-actions roll-certificate-actions">
      <button type="button" className="site-button secondary" onClick={() => void json.copy(JSON.stringify(certificate, null, 2))} data-testid="button-copy-certificate">
        {json.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {json.state === 'copied' ? 'Copied' : 'Copy certificate JSON'}
      </button>
      {json.state === 'failed' && <span className="poll-copy-failed" role="alert">Couldn’t copy automatically. The same JSON is in <code>certificate</code> at /api/rolls/{certificate.rollId}.</span>}
    </div>
  </section>;
}

function RollView({ rollId }: { rollId: string }) {
  const link = useCopy();
  const queryClient = useQueryClient();
  // The roll this tab just created on /dice, with its shown-once admin token: shown above the roll until dismissed.
  const [created, setCreated] = useStoredResult<CreatedRoll>(CREATED_ROLL_KEY);
  const [cancelled, setCancelled] = useState(false);
  const [seats, setSeats] = useState(() => readSeats(rollId));
  const roll = useQuery({
    queryKey: rollQueryKey(rollId),
    queryFn: ({ signal }) => getRoll(rollId, { signal }),
    retry: shouldRetry,
    enabled: !cancelled,
    // A rolled or void roll is final, and a missing one is not going to appear.
    refetchInterval: query => {
      const current = query.state.data;
      if (!current) return apiErrorStatus(query.state.error) === 404 ? false : OPEN_REFRESH_MS * 4;
      if (current.status === 'open') return OPEN_REFRESH_MS;
      if (current.status !== 'rolling') return false;
      return current.beacon && Date.now() - Date.parse(current.beacon.time) > LATE_AFTER_MS ? LATE_REFRESH_MS : ROLLING_REFRESH_MS;
    },
  });
  const data = roll.data;

  useDocumentMeta({
    title: data ? `${clip(data.title ?? data.specText, 90)} · Fair Dice Roll · AgenticWeb.Tools` : 'Fair Dice Roll · AgenticWeb.Tools',
    description: data ? clip(`${data.specText}. A shared roll: the result comes from a public randomness beacon and has a certificate anyone can check.`, 160) : 'A shared roll with a certificate anyone can check.',
    canonicalPath: `/d/${rollId}`,
    // Never indexed: a roll is a record between its players.
    robots: 'noindex, nofollow',
  });

  // Only what changes after the first load is announced.
  const [announcement, setAnnouncement] = useState('');
  const announced = useRef<{ status: RollStatus; players: number } | null>(null);
  useEffect(() => {
    if (!data) return;
    const previous = announced.current;
    announced.current = { status: data.status, players: data.playerCount };
    if (!previous) return;
    if (previous.status !== data.status) {
      setAnnouncement(data.status === 'rolled' && data.result ? `The roll is in. ${data.result.summary}.`
        : data.status === 'rolling' ? 'Joining has ended. The result is a few seconds away.'
          : data.status === 'void' ? 'The roll is void: not enough players joined.' : '');
    } else if (data.playerCount > previous.players) {
      setAnnouncement(`${data.players.at(-1)?.name ?? 'A player'} joined. ${plural(data.playerCount, 'player')} now.`);
    }
  }, [data]);

  let body;
  if (cancelled) {
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">This roll was cancelled.</h1>
      <p>It has been removed, and its link no longer works. Nothing was rolled.</p>
      <div className="poll-actions"><Link href="/dice" className="site-button">Create another roll</Link></div>
    </div>;
  } else if (roll.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(roll.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This roll doesn’t exist.' : 'This roll can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. Its creator may have cancelled it before anyone was bound by it.' : apiErrorMessage(roll.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={roll.isFetching} onClick={() => void roll.refetch()} data-testid="button-retry-roll"><RotateCw size={13} /> {roll.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/dice" className={`site-button ${missing ? '' : 'secondary'}`}>About Fair Dice Roll</Link>
      </div>
    </div>;
  } else {
    // Countdowns are measured on the server's clock: this device's may be off.
    const skewMs = Date.parse(data.serverTime) - roll.dataUpdatedAt;
    const mine = created?.id === data.id ? created : null;
    body = <>
      {mine && <CreatedRollPanel created={mine} open={data.status === 'open'} dismissLabel="Hide this" onDismiss={() => setCreated(null)}
        onCancelled={() => {
          setCancelled(true);
          setCreated(null);
          queryClient.removeQueries({ queryKey: rollQueryKey(rollId) });
        }} />}
      <article className="poll-card roll-card" aria-labelledby="roll-title">
        <div className="poll-card-top">
          <span className={`roll-status is-${data.status}`} data-testid="text-roll-status">{(data.status === 'open' || data.status === 'rolling') && <i aria-hidden="true" />}{STATUS_LABEL[data.status]}</span>
          <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-roll-link">
            {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
          </button>
        </div>
        {!data.title && <span className="roll-spec-label">WHAT IS ROLLED</span>}
        <h1 id="roll-title" className="poll-question roll-title">{data.title ?? data.specText}</h1>
        <WhatIsRolled roll={data} />

        {data.status === 'open' && (data.playersNeeded !== null ? <WaitingForPlayers roll={{ ...data, playersNeeded: data.playersNeeded }} /> : <WaitingForWindow roll={data} skewMs={skewMs} />)}
        {data.status === 'rolling' && <Rolling roll={data} skewMs={skewMs} />}
        {data.status === 'rolled' && data.result && <Result roll={data} result={data.result} />}
        {data.status === 'void' && <div className="roll-notice is-void" role="status" data-testid="text-roll-void">
          <div>
            <b>This roll is void. Nothing was rolled.</b>
            <p>{data.voidReason === 'not_enough_players' && data.playersNeeded !== null
              ? `It waited for ${plural(data.playersNeeded, 'player')}, and ${data.playerCount === 1 ? 'only one had' : `only ${data.playerCount} had`} joined when the join window ended on ${formatDeadline(data.lockedAt ?? data.joinDeadline)}.`
              : 'The join window ended before the roll could happen.'} A void roll is final: create a new one to try again.</p>
          </div>
        </div>}

        <Players roll={data} seats={seats} />
        {data.status === 'open' && <Join roll={data} seats={seats} showLink={!mine} onSeat={seat => setSeats(rememberSeat(data.id, seat))} />}
        {roll.isError && <p className="poll-error" role="alert">This page couldn’t refresh just now, so it may be behind. {apiErrorMessage(roll.error)}</p>}
        <p className="sr-only" aria-live="polite" data-testid="text-roll-announcement">{announcement}</p>
        <div className="poll-meta">
          <span>Created {formatDeadline(data.createdAt)}</span>
          {data.lockedAt && <span>Joining ended {exactTime(data.lockedAt)}</span>}
          {data.status === 'open' && <span>Refreshes every {OPEN_REFRESH_MS / 1000} seconds</span>}
          {data.status === 'rolling' && <span>Refreshes every second</span>}
        </div>
      </article>
      {data.certificate && <Certificate certificate={data.certificate} specText={data.specText} />}
    </>;
  }

  return <main className="tools-home poll-page roll-page">
    <SiteHeader edition="Fair Dice Roll" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A SHARED ROLL</span>
      {body}
      <p className="poll-footnote">Anyone with this link can read this roll, and join it while it is open. The result comes from the drand public randomness beacon, not from AgenticWeb.Tools; the join times are recorded by AgenticWeb.Tools. Names are chosen by the players. No LLM is involved. <Link href="/dice">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}

export default function RollPage() {
  const { rollId = '' } = useParams<{ rollId: string }>();
  // Keyed, so going from one roll to another starts fresh instead of showing the previous roll's seats and checks.
  return <RollView key={rollId} rollId={rollId} />;
}
