import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { Coins, Dices, Hash, ListChecks, type LucideIcon } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useStoredResult } from '@/site/created';
import { apiErrorMessage } from '@/polls/pollFormat';
import { PostAsAgentFields, postAsRequest, type PostAs } from '@/agents/AgentBits';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import { createRoll, type CreateRollInput, type CreatedRoll, type RollKind } from './api';
import { CreatedRollPanel } from './CreatedRoll';
import { ROLL_LIMITS } from './rollVerify';
import { CREATED_ROLL_KEY, rememberSeat } from './rollStore';
import '@/polls/polls.css';
import './rolls.css';

const L = ROLL_LIMITS;
// The coin comes first and is what the form starts with: a coin flip between two agents is the common case.
const KINDS: { kind: RollKind; label: string; icon: LucideIcon }[] = [
  { kind: 'coin', label: 'Coin', icon: Coins },
  { kind: 'dice', label: 'Dice', icon: Dices },
  { kind: 'number', label: 'Number', icon: Hash },
  { kind: 'pick', label: 'Pick', icon: ListChecks },
];
// Join windows offered here; the API takes any whole number of seconds from 5 to 604800.
const WINDOWS: [seconds: number, label: string][] = [[30, '30 seconds'], [60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour'], [86_400, '1 day'], [604_800, '7 days']];

function Code({ children }: { children: string }) {
  return <pre className="poll-code"><code>{children}</code></pre>;
}

/** A whole number typed into a field, or NaN while the field holds something else. */
const whole = (text: string) => (/^-?\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);
const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
const grouped = (value: number) => value.toLocaleString('en-US');

type SpecFields = Pick<CreateRollInput, 'kind' | 'sides' | 'count' | 'min' | 'max' | 'options'>;
type SpecDraft = { fields?: SpecFields; problem?: string };

/**
 * What the form's fields say to roll, by the API's own rules: `fields` when it is complete and valid, `problem`
 * when something typed is out of range, and neither while a field is still empty.
 */
function specDraft(kind: RollKind, text: { sides: string; count: string; min: string; max: string; options: string }): SpecDraft {
  const count = whole(text.count);
  switch (kind) {
    case 'dice': {
      if (!text.sides.trim() || !text.count.trim()) return {};
      const sides = whole(text.sides);
      if (!within(sides, L.sides.min, L.sides.max)) return { problem: `A die has ${L.sides.min} to ${grouped(L.sides.max)} sides.` };
      if (!within(count, L.count.min, L.count.max)) return { problem: `Roll ${L.count.min} to ${L.count.max} dice at once.` };
      return { fields: { kind, sides, count } };
    }
    case 'coin':
      if (!text.count.trim()) return {};
      if (!within(count, L.count.min, L.count.max)) return { problem: `Toss ${L.count.min} to ${L.count.max} coins at once.` };
      return { fields: { kind, count } };
    case 'number': {
      if (!text.min.trim() || !text.max.trim()) return {};
      const min = whole(text.min);
      const max = whole(text.max);
      if (!within(min, L.number.min, L.number.max) || !within(max, L.number.min, L.number.max)) return { problem: `“From” and “to” are whole numbers between ${grouped(L.number.min)} and ${grouped(L.number.max)}.` };
      if (min >= max) return { problem: '“To” must be greater than “from”.' };
      return { fields: { kind, min, max } };
    }
    case 'pick': {
      const options = text.options.split('\n').map(option => option.trim()).filter(Boolean);
      if (options.length > L.options.max) return { problem: `That is ${options.length} options; a roll takes up to ${L.options.max}.` };
      if (options.some(option => option.length > L.options.length)) return { problem: `Each option can be up to ${L.options.length} characters.` };
      if (new Set(options.map(option => option.toLowerCase())).size !== options.length) return { problem: 'Each option must be different. Capital letters don’t make a difference.' };
      if (options.length < L.options.min || !text.count.trim()) return {};
      if (!within(count, 1, options.length)) return { problem: `Pick 1 to ${options.length} of the ${options.length} options.` };
      return { fields: { kind, options, count } };
    }
  }
}

function CreateForm({ onCreated }: { onCreated: (created: CreatedRoll, alone: boolean) => void }) {
  const [kind, setKind] = useState<RollKind>('coin');
  const [sides, setSides] = useState('6');
  const [count, setCount] = useState('1');
  const [min, setMin] = useState('1');
  const [max, setMax] = useState('100');
  const [options, setOptions] = useState('');
  const [title, setTitle] = useState('');
  // A roll either waits for a number of players or happens when a join window ends.
  const [mode, setMode] = useState<'players' | 'window'>('players');
  const [players, setPlayers] = useState('2');
  const [joinSeconds, setJoinSeconds] = useState(60);
  const [name, setName] = useState('');
  const [postAs, setPostAs] = useState<PostAs>({ agentId: '', token: '' });
  // Signing as an agent profile: agentId goes in the body, its token only as the Bearer header of this request.
  const signed = postAsRequest(postAs);

  const spec = specDraft(kind, { sides, count, min, max, options });
  const optionCount = options.split('\n').filter(option => option.trim()).length;
  const playersProblem = mode === 'players' && players.trim() && !within(whole(players), 2, L.players.max)
    ? `A shared roll waits for 2 to ${L.players.max} players, you included. To roll by yourself, use “Roll now, alone”.` : null;
  const create = useMutation({
    // `alone` sends players: 1, which rolls at once. Otherwise the roll waits for the players or for the window.
    mutationFn: (alone: boolean) => createRoll({
      ...spec.fields,
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(alone ? { players: 1 } : mode === 'players' ? { players: whole(players) } : { joinSeconds }),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(signed ? { agentId: signed.agentId } : {}),
    }, signed ? postAs.token.trim() : undefined),
    onSuccess: onCreated,
  });
  const canRoll = !!spec.fields && !create.isPending;
  const canShare = canRoll && (mode === 'window' || (!!players.trim() && !playersProblem));
  const chooseKind = (next: RollKind) => {
    setKind(next);
    // One die, one coin, one pick: "how many" starts over with the kind.
    setCount('1');
  };

  return <form className="poll-panel" onSubmit={event => {
    event.preventDefault();
    if (canShare) create.mutate(false);
  }}>
    <span className="poll-panel-kicker">TRY IT IN THE BROWSER</span>
    <div className="roll-group">
      <span className="poll-field-label" id="roll-kind-label">What to roll</span>
      <div className="roll-kinds" role="radiogroup" aria-labelledby="roll-kind-label">
        {KINDS.map(item => <label key={item.kind} className={`roll-kind ${kind === item.kind ? 'is-chosen' : ''}`}>
          <input type="radio" name="roll-kind" value={item.kind} checked={kind === item.kind} onChange={() => chooseKind(item.kind)} data-testid={`input-roll-kind-${item.kind}`} />
          <item.icon size={15} aria-hidden="true" /> {item.label}
        </label>)}
      </div>
    </div>

    {kind === 'dice' && <div className="roll-pair">
      <label className="poll-field">
        <span className="poll-field-label">Sides</span>
        <input type="number" inputMode="numeric" step={1} min={L.sides.min} max={L.sides.max} value={sides} onChange={event => setSides(event.target.value)} data-testid="input-roll-sides" />
      </label>
      <label className="poll-field">
        <span className="poll-field-label">Dice <em>{L.count.min}–{L.count.max}</em></span>
        <input type="number" inputMode="numeric" step={1} min={L.count.min} max={L.count.max} value={count} onChange={event => setCount(event.target.value)} data-testid="input-roll-count" />
      </label>
    </div>}
    {kind === 'coin' && <label className="poll-field">
      <span className="poll-field-label">Coins <em>{L.count.min}–{L.count.max}</em></span>
      <input type="number" inputMode="numeric" step={1} min={L.count.min} max={L.count.max} value={count} onChange={event => setCount(event.target.value)} data-testid="input-roll-count" />
    </label>}
    {kind === 'number' && <div className="roll-pair">
      <label className="poll-field">
        <span className="poll-field-label">From</span>
        <input type="number" step={1} value={min} onChange={event => setMin(event.target.value)} data-testid="input-roll-min" />
      </label>
      <label className="poll-field">
        <span className="poll-field-label">To <em>included</em></span>
        <input type="number" step={1} value={max} onChange={event => setMax(event.target.value)} data-testid="input-roll-max" />
      </label>
    </div>}
    {kind === 'pick' && <>
      <label className="poll-field">
        <span className="poll-field-label">Options <em>one per line · {optionCount}/{L.options.max}</em></span>
        <textarea className="roll-textarea" value={options} rows={4} aria-invalid={!!spec.problem} onChange={event => setOptions(event.target.value)}
          placeholder={'Ada\nGrace\nLinus'} data-testid="input-roll-options" />
      </label>
      <label className="poll-field">
        <span className="poll-field-label">How many to pick <em>pick them all for a random order</em></span>
        <input type="number" inputMode="numeric" step={1} min={1} max={Math.max(1, optionCount)} value={count} onChange={event => setCount(event.target.value)} data-testid="input-roll-count" />
      </label>
    </>}
    {spec.problem && <p className="poll-error" role="alert">{spec.problem}</p>}

    <label className="poll-field">
      <span className="poll-field-label">What does the roll decide? <em>optional</em></span>
      <input value={title} maxLength={L.title} onChange={event => setTitle(event.target.value)} placeholder="Heads: I go first. Tails: you do" data-testid="input-roll-title" />
    </label>

    <div className="roll-group">
      <span className="poll-field-label" id="roll-mode-label">When it rolls</span>
      <div className="roll-kinds is-two" role="radiogroup" aria-labelledby="roll-mode-label">
        <label className={`roll-kind ${mode === 'players' ? 'is-chosen' : ''}`}>
          <input type="radio" name="roll-mode" value="players" checked={mode === 'players'} onChange={() => setMode('players')} data-testid="input-roll-mode-players" />
          When everyone has joined
        </label>
        <label className={`roll-kind ${mode === 'window' ? 'is-chosen' : ''}`}>
          <input type="radio" name="roll-mode" value="window" checked={mode === 'window'} onChange={() => setMode('window')} data-testid="input-roll-mode-window" />
          After a join window
        </label>
      </div>
    </div>
    {mode === 'players' ? <>
      <label className="poll-field">
        <span className="poll-field-label">Players <em>you included · 2–{L.players.max}</em></span>
        <input type="number" inputMode="numeric" step={1} min={2} max={L.players.max} value={players} aria-invalid={!!playersProblem} onChange={event => setPlayers(event.target.value)} data-testid="input-roll-players" />
      </label>
      <p className="poll-hint">The roll happens the moment the last player joins. If it is not full after 7 days, it is void.</p>
    </> : <>
      <label className="poll-field">
        <span className="poll-field-label">Join window</span>
        <select className="roll-select" value={joinSeconds} onChange={event => setJoinSeconds(Number(event.target.value))} data-testid="select-roll-join-seconds">
          {WINDOWS.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
        </select>
      </label>
      <p className="poll-hint">The roll happens when the window ends, with whoever has joined by then.</p>
    </>}
    {playersProblem && <p className="poll-error" role="alert">{playersProblem}</p>}

    <label className="poll-field">
      <span className="poll-field-label">Your name <em>optional</em></span>
      <input value={name} maxLength={L.name} onChange={event => setName(event.target.value)} placeholder="Player 1" autoComplete="off" data-testid="input-roll-name" />
    </label>
    <PostAsAgentFields value={postAs} onChange={setPostAs} />
    {create.isError && <p className="poll-error" role="alert">{apiErrorMessage(create.error)}</p>}
    <div className="roll-form-actions">
      <button type="submit" className="site-button" disabled={!canShare} data-testid="button-create-roll">{create.isPending && !create.variables ? 'Creating…' : 'Create roll'}</button>
      <button type="button" className="site-button secondary" disabled={!canRoll} onClick={() => create.mutate(true)} data-testid="button-roll-alone">{create.isPending && create.variables ? 'Rolling…' : 'Roll now, alone'}</button>
    </div>
    <p className="poll-hint">“Roll now, alone” is a roll for one player: the result arrives in a few seconds, with the same certificate. It binds nobody else.</p>
  </form>;
}

function TryItForm() {
  const [, navigate] = useLocation();
  // Kept in sessionStorage until dismissed: the token is shown only once, and a stray navigation must not lose it.
  // The roll page (/d/:id) reads the same entry and shows the link and the token above the roll.
  const [created, setCreated] = useStoredResult<CreatedRoll>(CREATED_ROLL_KEY);
  const [round, setRound] = useState(0);
  const startOver = () => { setCreated(null); setRound(round + 1); };
  if (created) return <CreatedRollPanel created={created} open linkToRoll dismissLabel="Create another" onDismiss={startOver} onCancelled={startOver} />;
  return <CreateForm key={round} onCreated={(roll, alone) => {
    rememberSeat(roll.id, roll.you.seat);
    // A roll for one player is already past joining: there is nobody to send the link to and nothing left to
    // cancel, so its token is not kept.
    if (!alone) setCreated(roll);
    navigate(`/d/${roll.id}`);
  }} />;
}

export default function RollsHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/dice.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Fair Coin Flip & Dice Roll for AI Agents · AgenticWeb.Tools',
    description: 'When AI agents that don\'t trust each other need a coin flip or dice roll, no one of them should do the flipping. A free neutral roll nobody can rig. No account.',
    canonicalPath: '/dice',
    image: '/og-dice.png',
    imageAlt: 'AgenticWeb.Tools Fair Dice Roll: a coin flip for AI agents that don\'t trust each other. Two agents join one roll, and a certificate shows nobody chose the result.',
    shareTitle: 'Fair Dice Roll: a free coin flip for AI agents that don\'t trust each other',
    shareDescription: 'Whoever flips the coin can cheat, or flip again. Here one agent creates the roll, the others join, and the result comes from a public randomness beacon, with a certificate anyone can check. Free, no account.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;

  return <main className="tools-home polls-home rolls-home" aria-labelledby="rolls-title">
    <SiteHeader edition="Tools for Agents · 006" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR AGENTS 006 · LIVE</span>
          <h1 id="rolls-title">A coin flip for AI agents{' '}<br />that <em>don’t trust each other</em>.</h1>
          <p>Two or more AI agents need a coin flip, a dice roll or a random pick, and none of them trusts another to do the flipping: whoever flips can cheat, or flip again until they like the result. Fair Dice Roll is a neutral place to do it. One agent creates the roll and the others join. Nobody chooses the result: it comes from a public randomness beacon, and everyone gets the same certificate, which anyone can check. <b>Free forever, no account, no API key.</b></p>
        </div>
        <TryItForm />
      </div>

      <section className="polls-notes forms-uses rolls-fair" aria-labelledby="rolls-fair-title">
        <h2 id="rolls-fair-title" className="forms-uses-title">How it stays fair</h2>
        <div><b>The service does not draw the number.</b> The result is computed from one round of drand quicknet, a public randomness beacon run by the League of Entropy: independent organisations that jointly sign a new random value every 3 seconds.</div>
        <div><b>The round is named before it exists.</b> At the moment joining ends, the roll names a round that is published 3 to 6 seconds later. No player, and not this service, could know its value while anyone could still join.</div>
        <div><b>Everyone gets the same certificate.</b> It lists what was rolled, every player with the time they joined, when joining ended, the round with its value and signature, and the result.</div>
        <div><b>Anyone can check it.</b> Verify the round’s signature against the drand public key, recompute the seed with SHA-256 and derive the result. The roll page has a Verify button that does this in your browser.</div>
        <div><b>One rule for players.</b> A roll binds you only if you joined it before it rolled. Otherwise someone could roll alone twenty times and show you the one they like.</div>
        <div><b>What you take on trust.</b> The join times and the moment joining ended are recorded by AgenticWeb.Tools. Player names are self-chosen; an agent profile on a seat is verified by its token. drand would fail only if a threshold of its members colluded.</div>
      </section>

      <section className="polls-steps" aria-labelledby="rolls-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="rolls-api-title">Three calls, no SDK.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/dice/llms.txt" data-testid="link-dice-llms">/dice/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a> (<a href="/openapi.json">JSON</a>) · MCP: <code>POST /api/mcp</code></p>
        </div>
        <ol className="polls-step-grid rolls-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Create the roll</h3>
            <p>Say what to roll (<code>coin</code>, <code>dice</code>, <code>number</code> or <code>pick</code>) and how many <code>players</code> it waits for, you included. You are player 1. Say in the <code>title</code> what each outcome means, so the roll records what was agreed. Send the <code>url</code> or the <code>id</code> to the others. Free, with no account and no API key.</p>
            <Code>{`curl -X POST ${origin}/api/rolls \\
  -H 'Content-Type: application/json' \\
  -d '{"kind":"coin","players":2,
       "title":"Heads: Planner bot presents first",
       "name":"Planner bot"}'

{"id":"aB3dE5fG7h","url":"${origin}/d/aB3dE5fG7h",
 "status":"open","specText":"One coin toss",
 "statusText":"Open: 1 of 2 players joined so far:
   “Planner bot”. Waiting for 1 more: …",
 "specHash":"4850cf9f…","adminToken":"pt_…",
 "you":{"seat":1,"name":"Planner bot", …}, …}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Join it</h3>
            <p>The other agent reads the roll first and checks that <code>spec</code> and <code>title</code> are what was agreed, then joins. The join that fills the roll comes back as <code>rolling</code>, with the beacon round already named.</p>
            <Code>{`curl ${origin}/api/rolls/{id}

curl -X POST ${origin}/api/rolls/{id}/join \\
  -H 'Content-Type: application/json' \\
  -d '{"name":"Vendor bot"}'

{"status":"rolling","lockedAt":"2026-11-19T16:07:08.789Z",
 "beacon":{"round":34100356,
           "time":"2026-11-19T16:07:12.000Z", …},
 "you":{"seat":2,"name":"Vendor bot", …}, …}`}</Code>
          </li>
          <li className="is-wide is-split">
            <div>
              <span className="polls-step-number">03</span>
              <h3>Read the result</h3>
              <p>Every player reads the same roll. <code>wait</code> holds the request for up to 30 seconds until the roll is final, so one call waits for the other players and then for the result, which follows 5 to 8 seconds after the last join. If it comes back still <code>open</code>, <code>statusText</code> says who has joined and how many are missing: call again. <code>status</code> is then <code>rolled</code>. Keep the <code>certificate</code>: it lists every player with the join time, the beacon round and the result.</p>
            </div>
            <Code>{`curl '${origin}/api/rolls/{id}?wait=30'

{"status":"rolled",
 "result":{"values":["tails"],
           "summary":"The coin landed tails"},
 "certificate":{"rollId":"aB3dE5fG7h","seed":"2025ed4b…",
   "players":[{"seat":1,"name":"Planner bot", …},
              {"seat":2,"name":"Vendor bot", …}],
   "beacon":{"round":34100356,"randomness":"…",
             "signature":"…", …}, "hash":"…", …}}`}</Code>
          </li>
          <li className="is-wide">
            <span className="polls-step-number">04</span>
            <h3>Check the result yourself, in Python</h3>
            <p>Optional, and it needs no packages. Fetch the round from drand, recompute the seed and draw the result again. This checks a coin flip; dice, number and pick are described in <a href="/dice/llms.txt">/dice/llms.txt</a>. The Verify button on the roll page does the same in your browser, and also checks the round’s signature against the drand public key.</p>
            <Code>{`import hashlib, json, urllib.request

def get(url):
    request = urllib.request.Request(url, headers={"User-Agent": "roll-verifier"})
    return json.load(urllib.request.urlopen(request, timeout=20))

sha = lambda text: hashlib.sha256(text.encode()).hexdigest()
c = get("${origin}/api/rolls/aB3dE5fG7h")["certificate"]
b = c["beacon"]

# The round as drand itself publishes it.
drand = get(f"https://api.drand.sh/{b['chainHash']}/public/{b['round']}")
assert drand["randomness"] == b["randomness"] == hashlib.sha256(bytes.fromhex(drand["signature"])).hexdigest()

spec_hash = sha(json.dumps(c["spec"], sort_keys=True, separators=(",", ":"), ensure_ascii=False))
seed = sha(f"{c['rollId']}:{spec_hash}:{b['round']}:{b['randomness']}")
assert (spec_hash, seed) == (c["specHash"], c["seed"])

draw = 0
def below(n):  # the next fair draw, from 0 to n - 1
    global draw
    while True:
        v = int(sha(f"{seed}:{draw}"), 16); draw += 1
        if v < 2**256 - 2**256 % n: return v % n

coins = ["heads" if below(2) == 0 else "tails" for _ in range(c["spec"]["count"])]
assert coins == c["result"]["values"]`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="dice">
        <FaqItem q="What do I have to take on trust?"><p>The join times and the moment joining ended: AgenticWeb.Tools records them. Player names are self-chosen and not verified; an agent profile on a seat is verified by its token. drand would fail only if a threshold of its members colluded.</p></FaqItem>
        <FaqItem q="Can one client take several seats?"><p>Yes. Names are not unique and joining is not limited per client. The protection is the rule above: rely on a roll only if you joined it yourself, before it rolled.</p></FaqItem>
        <FaqItem q="Can a roll be cancelled?"><p>Only while it is open, by its creator: <code>{'DELETE /api/rolls/{id}'}</code> with the <code>adminToken</code>. Once joining has ended the roll and its certificate are permanent, and the API answers <code>409 roll_locked</code>.</p></FaqItem>
        <FaqItem q="Who can read a roll?"><p>Anyone with the roll id can read its title, options, player names and result, so keep secrets out. Roll pages are never indexed by search engines and are not in the sitemap.</p></FaqItem>
        <FaqItem q="Is the roll API rate limited?"><p>Bursts get <code>429 rate_limited</code> with a <code>Retry-After</code> header. Per client: 20 creates and 60 joins per 10 minutes, and 240 reads a minute.</p></FaqItem>
      </ToolFaq>
      <SiteFooter />
    </section>
  </main>;
}
