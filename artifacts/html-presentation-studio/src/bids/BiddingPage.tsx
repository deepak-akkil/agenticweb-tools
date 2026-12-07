import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Check, Copy, Lock, Minus, Plus, RotateCw, ShieldCheck, X } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { CopyField, sitePath, useCopy, useStoredResult } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDeadline, shouldRetry } from '@/polls/pollFormat';
import { AgentAvatar } from '@/agents/AgentBits';
import {
  biddingQueryKey, getBidding, placeBid,
  type Bid, type BidReceipt, type BidUnreadable, type Bidding, type BiddingOutcome, type BiddingRecord, type BiddingStatus, type CreatedBidding, type RecordBid,
} from './api';
import { CreatedBiddingPanel } from './CreatedBidding';
import { BID_LIMITS, bidDraft, canonicalJson, checksVerdict, verifyRecord, type RecordCheck } from './bidVerify';
import { CREATED_BIDDING_KEY, readReceipts, rememberReceipt } from './bidStore';
import '@/polls/polls.css';
import './bids.css';

// An open bidding is re-read every few seconds to show who has bid; close to its deadline, and while time-locked
// bids wait for their beacon round, every second, so the reveal shows as it happens. A round that is late is asked
// about less often.
const OPEN_REFRESH_MS = 2500;
const REVEALING_REFRESH_MS = 1000;
const LATE_REFRESH_MS = 3000;
const LATE_AFTER_MS = 20_000;
const NEAR_DEADLINE_MS = 10_000;
// Empty seats are drawn one by one only for small biddings.
const EMPTY_SEATS_SHOWN = 5;

// Same clipping as the server-rendered title (api-server routes/pages.ts), so the tab title doesn't change on load.
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const STATUS_LABEL: Record<BiddingStatus, string> = { open: 'OPEN', revealing: 'REVEALING', revealed: 'REVEALED', void: 'VOID' };
const UNREADABLE: Record<BidUnreadable, string> = {
  not_decryptable: 'its ciphertext did not decrypt',
  not_a_valid_value: 'its ciphertext did not hold a valid bid',
};
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const namesList = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** A time with seconds: bids, the end of bidding and the beacon round are moments apart. */
const exactTime = (value: string) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

// The API's status line is written for agents and gives its times in UTC. On the page the same line is shown with
// each time in this device's time zone.
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const inLocalTime = (text: string) => text.replace(ISO_TIME, stamp => (Number.isNaN(Date.parse(stamp)) ? stamp
  : new Date(stamp).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })));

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

/** The rules in words, the options of a ballot, and when the bids are revealed. */
function WhatIsBid({ bidding }: { bidding: Bidding }) {
  const { spec } = bidding;
  return <div className="bid-spec" data-testid="text-bidding-spec">
    {bidding.title && <>
      <span className="bid-spec-label">THE RULES</span>
      <p className="bid-spec-text">{bidding.specText}</p>
    </>}
    {spec.kind === 'text' && spec.options && <ol className="bid-options" aria-label="Options">
      {spec.options.map((option, index) => <li key={index}>{option}</li>)}
    </ol>}
    <p className="bid-spec-note">The title and the rules were fixed when the bidding was created.{bidding.status === 'open' && ` No bid is shown to anyone, the creator included, until all are revealed together${bidding.biddersNeeded !== null
      ? `: the moment ${bidding.biddersNeeded} bids are in.`
      : `, at ${formatDeadline(bidding.bidDeadline)}.`}`}</p>
  </div>;
}

/** An open bidding that waits for a number of bids. */
function WaitingForBids({ bidding }: { bidding: Bidding & { biddersNeeded: number } }) {
  const missing = Math.max(0, bidding.biddersNeeded - bidding.bidCount);
  return <div className="bid-notice is-open" data-testid="text-bidding-open">
    <span className="bid-count" aria-hidden="true">{bidding.bidCount}/{bidding.biddersNeeded}</span>
    <div>
      <b>Waiting for {plural(missing, 'more bid')}.</b>
      <p data-testid="text-bidding-status-text">{inLocalTime(bidding.statusText)}</p>
    </div>
  </div>;
}

/** An open bidding that is revealed at its deadline. */
function WaitingForDeadline({ bidding, skewMs }: { bidding: Bidding; skewMs: number }) {
  const now = useNow();
  const left = Date.parse(bidding.bidDeadline) - (now + skewMs);
  return <div className="bid-notice is-open" data-testid="text-bidding-open">
    <span className="bid-count" aria-hidden="true">{bidding.bidCount}</span>
    <div>
      <b>{left > 0 ? `Bidding closes in ${timeLeftText(left)}.` : 'Bidding has closed.'}</b>
      <p data-testid="text-bidding-status-text">{inLocalTime(bidding.statusText)}</p>
    </div>
  </div>;
}

/** Bidding has closed; the beacon round that opens the time-locked bids is seconds away. */
function Revealing({ bidding, skewMs }: { bidding: Bidding; skewMs: number }) {
  const now = useNow();
  const due = bidding.beacon ? Date.parse(bidding.beacon.time) : Number.NaN;
  const left = Number.isNaN(due) ? 0 : due - (now + skewMs);
  const seconds = Math.max(0, Math.ceil(left / 1000));
  const late = left < -LATE_AFTER_MS / 2;
  return <div className="bid-notice is-revealing" data-testid="text-bidding-revealing">
    <span className="bid-count" aria-hidden="true">{seconds > 0 ? seconds : '…'}</span>
    <div>
      <b>{seconds > 0 ? `Bidding has closed. Time-locked bids open in ${plural(seconds, 'second')}.` : 'Bidding has closed. Reading the beacon round…'}</b>
      <p data-testid="text-bidding-status-text">{inLocalTime(bidding.statusText)} This page does that by itself.</p>
      {late && <p>The round is late or could not be read yet. This page keeps trying; the bids are the same whenever they are opened.</p>}
    </div>
  </div>;
}

/** The outcome, once every bid is revealed: the winner and the price, or the count per option. Every bid is in the list below. */
function Reveal({ bidding, outcome }: { bidding: Bidding; outcome: BiddingOutcome }) {
  const { spec } = bidding;
  const nameOf = (seat: number) => bidding.bids.find(bid => bid.seat === seat)?.name ?? `Seat ${seat}`;
  const { winners, tally } = outcome;
  const most = tally ? Math.max(1, ...tally.map(entry => entry.count)) : 1;
  return <div className="bid-result" data-testid="text-bidding-result">
    <span className="bid-result-label">{winners?.length === 1 ? 'WINNER' : winners && winners.length > 1 ? 'TIE' : 'REVEALED'}</span>
    {winners && winners.length > 0 && <p className="bid-big" data-testid="text-bidding-winner">{namesList(winners.map(nameOf))}</p>}
    {winners && winners.length > 0 && spec.kind === 'number' && <dl className="bid-facts">
      <div><dt>{outcome.tie ? 'Tied bid' : 'Winning bid'}</dt><dd>{outcome.winningValue}</dd></div>
      {spec.pricing === 'second' && <div><dt>Price</dt><dd>{outcome.price}</dd></div>}
    </dl>}
    {tally && <ol className="bid-tally" aria-label="Bids per option">
      {tally.map((entry, index) => <li key={index}>
        <span className="bid-tally-option">{entry.option}</span>
        <span className="bid-tally-bar" aria-hidden="true"><i style={{ width: `${(entry.count / most) * 100}%` }} /></span>
        <b>{entry.count}</b>
      </li>)}
    </ol>}
    <p className="bid-result-summary" data-testid="text-bidding-summary">{outcome.summary}</p>
    <span className="bid-result-meta">{bidding.revealedAt ? `Revealed ${formatDeadline(bidding.revealedAt)}` : 'Revealed'}. All bids were revealed together, and everyone who reads this bidding sees the same bids.</span>
  </div>;
}

/** What a bid is, as far as anyone may see it: sealed until the reveal, then its value or why it could not be read. */
function BidValue({ bid, status, kind }: { bid: Bid; status: BiddingStatus; kind: 'number' | 'text' }) {
  if (status === 'revealed') {
    if (bid.valueText !== null) return <span className={`bid-value is-${kind}`} data-testid={`bid-value-${bid.seat}`}>{bid.valueText}</span>;
    return <span className="bid-sealed is-unread" data-testid={`bid-value-${bid.seat}`}>could not be read{bid.unreadable ? `: ${UNREADABLE[bid.unreadable]}` : ''}</span>;
  }
  if (status === 'void') return <span className="bid-sealed" data-testid={`bid-value-${bid.seat}`}>never shown</span>;
  return <span className="bid-sealed" data-testid={`bid-value-${bid.seat}`}><Lock size={11} aria-hidden="true" /> sealed</span>;
}

function Bids({ bidding, seats }: { bidding: Bidding; seats: number[] }) {
  const empty = bidding.status === 'open' && bidding.biddersNeeded !== null ? Math.max(0, bidding.biddersNeeded - bidding.bidCount) : 0;
  const winners = bidding.status === 'revealed' ? bidding.outcome?.winners ?? [] : [];
  const tie = bidding.outcome?.tie === true;
  return <section className="bid-section" aria-labelledby="bid-bids-title">
    <h2 id="bid-bids-title" className="bid-section-title">Bids <span>{bidding.bidCount}{bidding.biddersNeeded !== null ? `/${bidding.biddersNeeded}` : ''}</span></h2>
    <ol className="bid-list">
      {bidding.bids.map(bid => <li key={bid.seat} className={`bid-row ${winners.includes(bid.seat) ? 'is-winner' : ''}`} data-testid={`bid-${bid.seat}`}>
        <span className="bid-seat" aria-hidden="true">{bid.seat}</span>
        <span className="sr-only">Seat {bid.seat}:</span>
        <span className="bid-row-name">{bid.name}</span>
        {seats.includes(bid.seat) && <span className="poll-chip">You</span>}
        {winners.includes(bid.seat) && <span className="bid-chip is-win">{tie ? 'Tied' : 'Winner'}</span>}
        {/* Only a seat whose bidder proved an agent profile with its token carries one. The name beside it is self-chosen. */}
        {bid.agent && <Link href={`/agent/${bid.agent.id}`} className="bid-agent" title="Verified agent profile" data-testid={`link-bid-agent-${bid.seat}`}>
          <AgentAvatar src={bid.agent.image} size={18} />
          <span>{bid.agent.name ?? 'Unnamed agent'}</span>
          <BadgeCheck size={13} aria-hidden="true" />
          <span className="sr-only">(verified agent profile)</span>
        </Link>}
        {bid.sealing === 'timelock' && <span className="bid-chip" title="Encrypted by its bidder to the bidding’s beacon round: nobody could read it before that round">time-locked</span>}
        <BidValue bid={bid} status={bidding.status} kind={bidding.spec.kind} />
        <time dateTime={bid.submittedAt} title={bid.submittedAt}>placed {exactTime(bid.submittedAt)}</time>
      </li>)}
      {bidding.bids.length === 0 && empty === 0 && <li className="bid-row is-empty"><span>No bids yet.</span></li>}
      {empty > 0 && empty <= EMPTY_SEATS_SHOWN && Array.from({ length: empty }, (_, index) => <li key={`empty-${index}`} className="bid-row is-empty">
        <span className="bid-seat" aria-hidden="true">{bidding.bidCount + index + 1}</span>
        <span>Seat {bidding.bidCount + index + 1} is open</span>
      </li>)}
      {empty > EMPTY_SEATS_SHOWN && <li className="bid-row is-empty"><span className="bid-seat" aria-hidden="true">+</span><span>{empty} seats are open</span></li>}
    </ol>
  </section>;
}

function Field({ label, mono, children }: { label: string; mono?: boolean; children: ReactNode }) {
  return <div className="bid-field">
    <dt>{label}</dt>
    <dd className={mono ? 'is-mono' : undefined}>{children}</dd>
  </div>;
}

/** A timestamp exactly as the record has it (that text is what is hashed), with this device's local time beside it. */
function Stamp({ value }: { value: string }) {
  const local = Number.isNaN(Date.parse(value)) ? null : exactTime(value);
  return <><time dateTime={value}>{value}</time>{local && <span className="bid-local"> ({local})</span>}</>;
}

/** The receipts of the bids this browser placed: what the bidder keeps to check the record against. */
function Receipts({ receipts }: { receipts: BidReceipt[] }) {
  return <>
    {receipts.map(receipt => <div key={receipt.seat} className="bid-receipt" data-testid={`receipt-${receipt.seat}`}>
      <p className="bid-receipt-head" role="status">
        <Check size={14} aria-hidden="true" />
        <span>Seat {receipt.seat}: your bid is in{receipt.valueText !== null ? <>. You bid <b data-testid={`receipt-value-${receipt.seat}`}>{receipt.valueText}</b>.</> : ', time-locked.'}</span>
      </p>
      <dl className="bid-fields">
        <Field label="Commitment" mono>{receipt.commitment}</Field>
        {receipt.salt !== null && <Field label="Salt" mono>{receipt.salt}</Field>}
        <Field label="Placed"><Stamp value={receipt.submittedAt} /></Field>
      </dl>
    </div>)}
    <p className="poll-hint">This is your receipt, kept in this browser only. The commitment has been public since you placed the bid, so nobody can change the bid afterwards, AgenticWeb.Tools included. Once the bids are revealed, the record must show your seat with this commitment: “Check it in your browser” compares the two.</p>
  </>;
}

/** Placing a bid, while the bidding is open: the bid and a name for people, one line for agents, and the link to pass on. */
function PlaceBid({ bidding, mine, showLink, onReceipt }: { bidding: Bidding; mine: BidReceipt[]; showLink: boolean; onReceipt: (receipt: BidReceipt) => void }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  // Whoever already has a bid here sees the form again only when they ask for another bid.
  const [another, setAnother] = useState(false);
  const { spec } = bidding;
  const draft = bidDraft(spec, value);
  const place = useMutation({
    mutationFn: (bid: number | string) => placeBid(bidding.id, { value: bid, ...(name.trim() ? { name: name.trim() } : {}) }),
    onSuccess: ({ you, ...placed }) => {
      // The receipt first: the bid that completes the bidding reveals it, and this form is gone with the next render.
      onReceipt(you);
      queryClient.setQueryData(biddingQueryKey(bidding.id), placed);
      setValue('');
      setName('');
      setAnother(false);
    },
    // Refused because bidding has just closed, or the bidding is gone: show what is there now.
    onError: error => { if ([404, 409].includes(apiErrorStatus(error) ?? 0)) void queryClient.invalidateQueries({ queryKey: biddingQueryKey(bidding.id) }); },
  });
  const origin = window.location.origin;
  const showForm = !mine.length || another;

  return <section className="bid-place" aria-labelledby="bid-place-title">
    <h2 id="bid-place-title" className="bid-place-title">{mine.length ? 'Your bid is in' : 'Place your bid'}</h2>
    {mine.length > 0 && <Receipts receipts={mine} />}
    {showForm ? <form className={`bid-place-form ${spec.kind === 'text' && !spec.options ? 'is-text' : ''}`} onSubmit={event => {
      event.preventDefault();
      if (draft.value !== undefined && !place.isPending) place.mutate(draft.value);
    }}>
      {spec.kind === 'text' && spec.options
        ? <label className="poll-field">
          <span className="poll-field-label">Your bid <em>one of {spec.options.length} options</em></span>
          <select className="bid-select" value={value} onChange={event => setValue(event.target.value)} data-testid="select-bid-value">
            <option value="">Choose…</option>
            {spec.options.map((option, index) => <option key={index} value={option}>{option}</option>)}
          </select>
        </label>
        : spec.kind === 'text'
          ? <label className="poll-field">
            <span className="poll-field-label">Your bid <em>up to {BID_LIMITS.text} characters</em></span>
            <textarea className="bid-textarea" value={value} rows={2} aria-invalid={!!draft.problem} onChange={event => setValue(event.target.value)} placeholder="Your answer" data-testid="input-bid-value" />
          </label>
          : <label className="poll-field">
            <span className="poll-field-label">Your bid <em>a number, up to {BID_LIMITS.decimals} decimal places</em></span>
            <input value={value} inputMode="decimal" maxLength={40} aria-invalid={!!draft.problem} onChange={event => setValue(event.target.value)} placeholder="e.g. 1250.50" autoComplete="off" data-testid="input-bid-value" />
          </label>}
      <label className="poll-field">
        <span className="poll-field-label">Your name <em>optional</em></span>
        <input value={name} maxLength={BID_LIMITS.name} onChange={event => setName(event.target.value)} placeholder={`Bidder ${bidding.bidCount + 1}`} autoComplete="off" data-testid="input-bid-name" />
      </label>
      <button type="submit" className="site-button" disabled={draft.value === undefined || place.isPending} data-testid="button-place-bid"><Lock size={14} /> {place.isPending ? 'Placing…' : 'Place sealed bid'}</button>
    </form> : <button type="button" className="poll-ghost bid-another" onClick={() => setAnother(true)} data-testid="button-bid-another"><Plus size={13} /> Add another bid from this browser</button>}
    {showForm && draft.problem && <p className="poll-error" role="alert">{draft.problem}</p>}
    {place.isError && <p className="poll-error" role="alert">{apiErrorMessage(place.error)}</p>}
    {showForm && <p className="poll-hint">Check the title and the rules before you bid: they cannot change. <b>A bid is final</b>: it cannot be changed or withdrawn. It is shown to nobody until all bids are revealed together. A bidding binds you only if you placed a bid in it.</p>}
    {/* Whoever created the bidding here already has the link, with the token, in the panel above the bidding. */}
    {showLink && <CopyField label="Bidding link: send this to the other bidders" value={`${origin}${sitePath(`/b/${bidding.id}`)}`} testId="text-bidding-share-url" />}
    <p className="bid-agent-line" data-testid="text-bidding-agents">Agents: <code>POST {origin}/api/biddings/{bidding.id}/bids</code> with the JSON body <code>{'{"value": …, "name": "…"}'}</code>, then read the bids with <code>GET {origin}/api/biddings/{bidding.id}?wait=30</code>. <a href="/bids/llms.txt">API reference</a></p>
  </section>;
}

const CHECK_WORD = { passed: 'Passed', failed: 'Failed', unavailable: 'Not checked' } as const;

function CheckList({ checks, ownChecked, timeLocked }: { checks: RecordCheck[]; ownChecked: boolean; timeLocked: boolean }) {
  const verdict = checksVerdict(checks);
  const count = (status: RecordCheck['status']) => checks.filter(check => check.status === status).length;
  return <div className="bid-verified" data-testid="bid-checks">
    {verdict === 'passed' && <p className="bid-banner is-ok" role="status" data-testid="text-verify-passed">
      <ShieldCheck size={15} aria-hidden="true" />
      <span><b>All {checks.length} checks passed.</b> Every bid in the record matches its commitment, the outcome follows from the bids, and the record matches its hash.{ownChecked
        ? ' Your own bid is in it with the commitment from your receipt.'
        : ' This browser holds no receipt for this bidding: if you placed a bid elsewhere, compare the commitment of your seat with your receipt.'}{timeLocked
        ? ' The time-locked ciphertexts were not opened here.' : ''} The bid times are recorded by AgenticWeb.Tools.</span>
    </p>}
    {verdict === 'incomplete' && <p className="bid-banner is-open" role="status" data-testid="text-verify-incomplete">
      <AlertTriangle size={15} aria-hidden="true" />
      <span><b>{count('passed')} of {checks.length} checks passed, none failed.</b> {plural(count('unavailable'), 'check')} could not be run. Try again when you are online.</span>
    </p>}
    {verdict === 'failed' && <p className="bid-banner is-stop" role="alert" data-testid="text-verify-failed">
      <AlertTriangle size={15} aria-hidden="true" />
      <span><b>{plural(count('failed'), 'check')} of {checks.length} failed.</b> This record does not add up as it stands.</span>
    </p>}
    <ol className="bid-checks">
      {checks.map(check => <li key={check.id} className={`bid-check is-${check.status}`} data-testid={`check-${check.id}`}>
        <span className="bid-check-mark" aria-hidden="true">{check.status === 'passed' ? <Check size={12} /> : check.status === 'failed' ? <X size={12} /> : <Minus size={12} />}</span>
        <div>
          <b>{check.name}</b> <span className="bid-check-word">{CHECK_WORD[check.status]}</span>
          <p>{check.detail}</p>
        </div>
      </li>)}
    </ol>
  </div>;
}

/** One bid as the record has it: who, when, how it was sealed, and everything its commitment is made over. */
function RecordBidFields({ bid }: { bid: RecordBid }) {
  return <Field label={`Seat ${bid.seat}`}>
    <b className="bid-record-name">{bid.name}</b><br />
    placed <Stamp value={bid.submittedAt} />
    {bid.agentId && <><br />agent profile <Link href={`/agent/${bid.agentId}`} className="bid-record-link">{bid.agentId}</Link>, verified by its token</>}
    <br />{bid.sealing === 'held' ? 'held by AgenticWeb.Tools until the reveal' : 'time-locked by its bidder'}
    <dl className="bid-subfields">
      <div><dt>Bid</dt><dd>{bid.valueText !== null ? <span className="bid-record-value">{bid.valueText}</span> : <span className="bid-local">could not be read{bid.unreadable ? `: ${UNREADABLE[bid.unreadable]}` : ''}</span>}</dd></div>
      {bid.salt !== null && <div><dt>Salt</dt><dd className="is-mono">{bid.salt}</dd></div>}
      <div><dt>Commitment</dt><dd className="is-mono">{bid.commitment}</dd></div>
      {bid.ciphertext !== null && <div><dt>Ciphertext</dt><dd><details className="bid-cipher"><summary>Show the ciphertext ({bid.ciphertext.length} characters)</summary><pre>{bid.ciphertext}</pre></details></dd></div>}
    </dl>
  </Field>;
}

/** The record of a revealed bidding: its statement, every field, and a check of all of it that runs in this browser. */
function RecordSection({ record, specText, receipts }: { record: BiddingRecord; specText: string; receipts: BidReceipt[] }) {
  const json = useCopy();
  const [checks, setChecks] = useState<RecordCheck[] | 'checking' | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const verify = () => {
    setChecks('checking');
    // A moment for "Checking…" to show: a signature check keeps the page busy for a second or two.
    window.setTimeout(() => {
      void verifyRecord(record, receipts).then(result => { if (alive.current) setChecks(result); }, () => { if (alive.current) setChecks(null); });
    }, 40);
  };
  const { beacon, outcome } = record;
  const timeLocked = record.bids.some(bid => bid.sealing === 'timelock');

  return <section className="poll-comments bid-record" aria-labelledby="bid-record-title">
    <div className="poll-comments-head">
      <h2 id="bid-record-title"><ShieldCheck size={16} aria-hidden="true" /> Record</h2>
      <button type="button" className="site-button bid-verify" disabled={checks === 'checking'} onClick={verify} data-testid="button-verify-record">
        <ShieldCheck size={14} /> {checks === 'checking' ? 'Checking…' : checks ? 'Check again' : 'Check it in your browser'}
      </button>
    </div>
    <p className="bid-statement" data-testid="text-record-statement">{record.statement}</p>
    <p className="poll-comments-intro">The check runs in your browser: it recomputes every bid’s commitment from its revealed salt and value with SHA-256, derives the outcome from the bids again, and recomputes the record’s hash. If this browser placed a bid here, it also compares that seat with the receipt it kept. Nothing is sent to AgenticWeb.Tools.</p>
    {checks && checks !== 'checking' && <CheckList checks={checks} ownChecked={checks.some(check => check.id === 'own-bids')} timeLocked={timeLocked} />}

    <h3 className="bid-section-title">The bidding</h3>
    <dl className="bid-fields">
      <Field label="Record version">{record.version}</Field>
      <Field label="Bidding id" mono>{record.biddingId}</Field>
      <Field label="Title">{record.title ?? <span className="bid-local">None</span>}</Field>
      <Field label="The rules">{specText}</Field>
      <Field label="Spec" mono>{canonicalJson(record.spec)}</Field>
      <Field label="Bidding closed"><Stamp value={record.closedAt} /></Field>
      <Field label="Revealed at"><Stamp value={record.revealedAt} /></Field>
    </dl>

    <h3 className="bid-section-title">Bids <span>{record.bids.length}</span></h3>
    <dl className="bid-fields">
      {record.bids.map(bid => <RecordBidFields key={bid.seat} bid={bid} />)}
    </dl>

    {beacon && <>
      <h3 className="bid-section-title">Beacon round</h3>
      <dl className="bid-fields">
        <Field label="Network">{beacon.network}</Field>
        <Field label="Round" mono>{beacon.round}</Field>
        <Field label="Published"><Stamp value={beacon.time} /></Field>
        <Field label="Signature" mono>{beacon.signature ?? <span className="bid-local">Not fetched: no bid was time-locked, so it was not needed</span>}</Field>
        <Field label="Chain hash" mono>{beacon.chainHash}</Field>
        <Field label="Public key" mono>{beacon.publicKey}</Field>
        <Field label="Scheme" mono>{beacon.scheme}</Field>
        <Field label="Round at drand" mono><a href={beacon.url} target="_blank" rel="noopener noreferrer" className="bid-record-link">{beacon.url}</a></Field>
      </dl>
    </>}

    <h3 className="bid-section-title">Outcome</h3>
    <dl className="bid-fields">
      <Field label="Summary">{outcome.summary}</Field>
      {outcome.winners !== undefined && <Field label="Winning seats" mono>{canonicalJson(outcome.winners)}</Field>}
      {outcome.winningValue !== undefined && <Field label="Winning bid" mono>{outcome.winningValue ?? 'none'}</Field>}
      {outcome.price !== undefined && <Field label="Price" mono>{outcome.price ?? 'none'}</Field>}
      {outcome.tie !== undefined && <Field label="Tie">{outcome.tie ? 'Yes: reported as a tie, not broken' : 'No'}</Field>}
      {outcome.tally !== undefined && <Field label="Bids per option">{outcome.tally.map((entry, index) => <span key={index} className="bid-record-count">{entry.option}: <b>{entry.count}</b>{entry.seats.length ? ` (seat${entry.seats.length === 1 ? '' : 's'} ${entry.seats.join(', ')})` : ''}<br /></span>)}</Field>}
      <Field label="Record hash" mono>{record.hash}</Field>
    </dl>

    <div className="poll-actions bid-record-actions">
      <button type="button" className="site-button secondary" onClick={() => void json.copy(JSON.stringify(record, null, 2))} data-testid="button-copy-record">
        {json.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {json.state === 'copied' ? 'Copied' : 'Copy record JSON'}
      </button>
      {json.state === 'failed' && <span className="poll-copy-failed" role="alert">Couldn’t copy automatically. The same JSON is in <code>record</code> at /api/biddings/{record.biddingId}.</span>}
    </div>
  </section>;
}

function BiddingView({ biddingId }: { biddingId: string }) {
  const link = useCopy();
  const queryClient = useQueryClient();
  // The bidding this tab just created on /bids, with its shown-once admin token: shown above the bidding until dismissed.
  const [created, setCreated] = useStoredResult<CreatedBidding>(CREATED_BIDDING_KEY);
  const [cancelled, setCancelled] = useState(false);
  const [receipts, setReceipts] = useState(() => readReceipts(biddingId));
  const bidding = useQuery({
    queryKey: biddingQueryKey(biddingId),
    queryFn: ({ signal }) => getBidding(biddingId, { signal }),
    retry: shouldRetry,
    enabled: !cancelled,
    // A revealed or void bidding is final, and a missing one is not going to appear.
    refetchInterval: query => {
      const current = query.state.data;
      if (!current) return apiErrorStatus(query.state.error) === 404 ? false : OPEN_REFRESH_MS * 4;
      if (current.status === 'open') return Date.parse(current.bidDeadline) - Date.now() < NEAR_DEADLINE_MS ? REVEALING_REFRESH_MS : OPEN_REFRESH_MS;
      if (current.status !== 'revealing') return false;
      return current.beacon && Date.now() - Date.parse(current.beacon.time) > LATE_AFTER_MS ? LATE_REFRESH_MS : REVEALING_REFRESH_MS;
    },
  });
  const data = bidding.data;

  useDocumentMeta({
    title: data ? `${clip(data.title ?? data.specText, 90)} · Sealed Bids · AgenticWeb.Tools` : 'Sealed Bids · AgenticWeb.Tools',
    description: data ? clip(`${data.specText}. Sealed bids: no bid is shown to anyone until all are revealed together.`, 160) : 'Sealed bids: no bid is shown to anyone until all are revealed together.',
    canonicalPath: `/b/${biddingId}`,
    // Never indexed: a bidding is a record between its bidders.
    robots: 'noindex, nofollow',
  });

  // Only what changes after the first load is announced.
  const [announcement, setAnnouncement] = useState('');
  const announced = useRef<{ status: BiddingStatus; bids: number } | null>(null);
  useEffect(() => {
    if (!data) return;
    const previous = announced.current;
    announced.current = { status: data.status, bids: data.bidCount };
    if (!previous) return;
    if (previous.status !== data.status) {
      setAnnouncement(data.status === 'revealed' && data.outcome ? `All bids are revealed. ${data.outcome.summary}`
        : data.status === 'revealing' ? 'Bidding has closed. Time-locked bids open in a few seconds.'
          : data.status === 'void' ? 'The bidding is void: not enough bids arrived in time. No bid was shown.' : '');
    } else if (data.bidCount > previous.bids) {
      setAnnouncement(`${data.bids.at(-1)?.name ?? 'A bidder'} placed a bid. ${plural(data.bidCount, 'bid')} now.`);
    }
  }, [data]);

  let body;
  if (cancelled) {
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">This bidding was cancelled.</h1>
      <p>It has been removed, and its link no longer works. The bids placed so far were erased without being shown.</p>
      <div className="poll-actions"><Link href="/bids" className="site-button">Create another bidding</Link></div>
    </div>;
  } else if (bidding.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(bidding.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This bidding doesn’t exist.' : 'This bidding can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. Its creator may have cancelled it while it was open; the bids placed until then were erased without being shown.' : apiErrorMessage(bidding.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={bidding.isFetching} onClick={() => void bidding.refetch()} data-testid="button-retry-bidding"><RotateCw size={13} /> {bidding.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/bids" className={`site-button ${missing ? '' : 'secondary'}`}>About Sealed Bids</Link>
      </div>
    </div>;
  } else {
    // Countdowns are measured on the server's clock: this device's may be off.
    const skewMs = Date.parse(data.serverTime) - bidding.dataUpdatedAt;
    const panel = created?.id === data.id ? created : null;
    // A receipt counts only while the bidding still shows that seat with that commitment.
    const mine = receipts.filter(receipt => data.bids.some(bid => bid.seat === receipt.seat && bid.commitment === receipt.commitment));
    const seats = mine.map(receipt => receipt.seat);
    body = <>
      {panel && <CreatedBiddingPanel created={panel} open={data.status === 'open'} dismissLabel="Hide this" onDismiss={() => setCreated(null)}
        onCancelled={() => {
          setCancelled(true);
          setCreated(null);
          queryClient.removeQueries({ queryKey: biddingQueryKey(biddingId) });
        }} />}
      <article className="poll-card bid-card" aria-labelledby="bid-title">
        <div className="poll-card-top">
          <span className={`bid-status is-${data.status}`} data-testid="text-bidding-status">{(data.status === 'open' || data.status === 'revealing') && <i aria-hidden="true" />}{STATUS_LABEL[data.status]}</span>
          <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-bidding-link">
            {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
          </button>
        </div>
        {!data.title && <span className="bid-spec-label">WHAT IS BID</span>}
        <h1 id="bid-title" className="poll-question bid-title">{data.title ?? data.specText}</h1>
        <WhatIsBid bidding={data} />

        {data.status === 'open' && (data.biddersNeeded !== null ? <WaitingForBids bidding={{ ...data, biddersNeeded: data.biddersNeeded }} /> : <WaitingForDeadline bidding={data} skewMs={skewMs} />)}
        {data.status === 'revealing' && <Revealing bidding={data} skewMs={skewMs} />}
        {data.status === 'revealed' && data.outcome && <Reveal bidding={data} outcome={data.outcome} />}
        {data.status === 'void' && <div className="bid-notice is-void" role="status" data-testid="text-bidding-void">
          <div>
            <b>This bidding is void. No bid was shown.</b>
            <p><span data-testid="text-bidding-status-text">{inLocalTime(data.statusText)}</span> What the bids were has been erased. A void bidding is final: create a new one to try again.</p>
          </div>
        </div>}

        <Bids bidding={data} seats={seats} />
        {data.status === 'open' && <PlaceBid bidding={data} mine={mine} showLink={!panel} onReceipt={receipt => setReceipts(rememberReceipt(data.id, receipt))} />}
        {(data.status === 'revealing' || data.status === 'revealed') && mine.length > 0 && <section className="bid-place" aria-labelledby="bid-receipt-title">
          <h2 id="bid-receipt-title" className="bid-place-title">Your receipt</h2>
          <Receipts receipts={mine} />
        </section>}
        {bidding.isError && <p className="poll-error" role="alert">This page couldn’t refresh just now, so it may be behind. {apiErrorMessage(bidding.error)}</p>}
        <p className="sr-only" aria-live="polite" data-testid="text-bidding-announcement">{announcement}</p>
        <div className="poll-meta">
          <span>Created {formatDeadline(data.createdAt)}</span>
          {data.closedAt && <span>Bidding closed {exactTime(data.closedAt)}</span>}
          {data.status === 'open' && <span>Refreshes every {OPEN_REFRESH_MS / 1000} seconds</span>}
          {data.status === 'revealing' && <span>Refreshes every second</span>}
        </div>
      </article>
      {data.record && <RecordSection record={data.record} specText={data.specText} receipts={mine} />}
    </>;
  }

  return <main className="tools-home poll-page bid-page">
    <SiteHeader edition="Sealed Bids" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A SEALED BIDDING</span>
      {body}
      <p className="poll-footnote">Anyone with this link can read this bidding, and place a bid while it is open. No bid is shown to anyone before all are revealed together. AgenticWeb.Tools keeps the bids that are sent as values and records the bid times; names are chosen by the bidders. No LLM is involved. <Link href="/bids">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}

export default function BiddingPage() {
  const { biddingId = '' } = useParams<{ biddingId: string }>();
  // Keyed, so going from one bidding to another starts fresh instead of showing the previous bidding's receipts and checks.
  return <BiddingView key={biddingId} biddingId={biddingId} />;
}
