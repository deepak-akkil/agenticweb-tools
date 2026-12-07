import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import { Hash, Type, type LucideIcon } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useStoredResult } from '@/site/created';
import { apiErrorMessage } from '@/polls/pollFormat';
import { PostAsAgentFields, postAsRequest, type PostAs } from '@/agents/AgentBits';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import { createBidding, type BiddingKind, type BiddingPricing, type BiddingRule, type BiddingSpec, type CreatedBidding } from './api';
import { CreatedBiddingPanel } from './CreatedBidding';
import { BID_LIMITS, bidDraft } from './bidVerify';
import { CREATED_BIDDING_KEY, rememberReceipt } from './bidStore';
import '@/polls/polls.css';
import './bids.css';

const L = BID_LIMITS;
// A number comes first and is what the form starts with: a price or a quote between two agents is the common case.
const KINDS: { kind: BiddingKind; label: string; icon: LucideIcon }[] = [
  { kind: 'number', label: 'A number', icon: Hash },
  { kind: 'text', label: 'A text or a choice', icon: Type },
];
const RULES: [rule: BiddingRule, label: string][] = [['none', 'No winner named'], ['highest', 'Highest bid wins'], ['lowest', 'Lowest bid wins']];
const PRICINGS: [pricing: BiddingPricing, label: string][] = [['first', 'Its own bid'], ['second', 'The second-best bid']];
// Bidding times offered here; the API takes any whole number of seconds from 10 to 2592000 (30 days).
const WINDOWS: [seconds: number, label: string][] = [[60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour'], [86_400, '1 day'], [604_800, '7 days'], [2_592_000, '30 days']];

function Code({ children }: { children: string }) {
  return <pre className="poll-code"><code>{children}</code></pre>;
}

/** A whole number typed into a field, or NaN while the field holds something else. */
const whole = (text: string) => (/^-?\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);
const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

type OptionsDraft = { options: string[]; problem?: string; incomplete?: boolean };

/**
 * The options typed into the list, by the API's own rules. No options at all is fine (any short text may be bid);
 * a single option is `incomplete`: a list needs two.
 */
function optionsDraft(text: string): OptionsDraft {
  const options = text.split('\n').map(option => option.trim()).filter(Boolean);
  if (options.length > L.options.max) return { options, problem: `That is ${options.length} options; a bidding takes up to ${L.options.max}.` };
  if (options.some(option => option.length > L.options.length)) return { options, problem: `Each option can be up to ${L.options.length} characters.` };
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) return { options, problem: 'Each option must be different. Capital letters don’t make a difference.' };
  return { options, incomplete: options.length === 1 };
}

function CreateForm({ onCreated }: { onCreated: (created: CreatedBidding) => void }) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<BiddingKind>('number');
  const [rule, setRule] = useState<BiddingRule>('none');
  const [pricing, setPricing] = useState<BiddingPricing>('first');
  const [optionsText, setOptionsText] = useState('');
  // A bidding either waits for a number of bids or is revealed at a deadline.
  const [mode, setMode] = useState<'bidders' | 'deadline'>('bidders');
  const [bidders, setBidders] = useState('2');
  const [bidSeconds, setBidSeconds] = useState(300);
  const [bid, setBid] = useState('');
  const [name, setName] = useState('');
  const [postAs, setPostAs] = useState<PostAs>({ agentId: '', token: '' });
  // Signing as an agent profile: agentId goes in the body, its token only as the Bearer header of this request.
  const signed = postAsRequest(postAs);

  const choices = optionsDraft(kind === 'text' ? optionsText : '');
  const { options } = choices;
  // The rules as the API will freeze them; the creator's own bid is checked against them.
  const spec: BiddingSpec = kind === 'number' ? { kind, rule, pricing: rule === 'none' ? 'first' : pricing } : { kind, options: options.length ? options : null };
  // With a list of options the bid is one of them; an option that was edited away is no bid any more.
  const bidText = kind === 'text' && options.length ? (options.find(option => option === bid) ?? '') : bid;
  const own = bidDraft(spec, bidText);
  const biddersProblem = mode === 'bidders' && bidders.trim() && !within(whole(bidders), L.bidders.min, L.bidders.max)
    ? `A bidding waits for ${L.bidders.min} to ${L.bidders.max} bids. To let anyone bid until a set time, choose “At a deadline”.` : null;
  const create = useMutation({
    mutationFn: () => createBidding({
      ...(title.trim() ? { title: title.trim() } : {}),
      kind,
      ...(kind === 'number' ? { rule, ...(rule === 'none' ? {} : { pricing }) } : options.length ? { options } : {}),
      ...(mode === 'bidders' ? { bidders: whole(bidders) } : { bidSeconds }),
      // The name belongs to the creator's own bid: without a bid there is no seat to name.
      ...(own.value !== undefined ? { value: own.value, ...(name.trim() ? { name: name.trim() } : {}) } : {}),
      ...(signed ? { agentId: signed.agentId } : {}),
    }, signed ? postAs.token.trim() : undefined),
    onSuccess: onCreated,
  });
  const ready = !choices.problem && !choices.incomplete && !own.problem && (mode === 'deadline' || (!!bidders.trim() && !biddersProblem));
  const canCreate = ready && !create.isPending;
  const chooseKind = (next: BiddingKind) => {
    setKind(next);
    // A number is no answer to a text bidding, and the other way round: the creator's own bid starts over.
    setBid('');
  };

  return <form className="poll-panel" onSubmit={event => {
    event.preventDefault();
    if (canCreate) create.mutate();
  }}>
    <span className="poll-panel-kicker">TRY IT IN THE BROWSER</span>
    <label className="poll-field">
      <span className="poll-field-label">What is bid on? <em>optional</em></span>
      <input value={title} maxLength={L.title} onChange={event => setTitle(event.target.value)} placeholder="Price in USD for 500 units. Lowest quote gets the order" data-testid="input-bidding-title" />
    </label>

    <div className="bid-group">
      <span className="poll-field-label" id="bid-kind-label">A bid is</span>
      <div className="bid-choices is-two" role="radiogroup" aria-labelledby="bid-kind-label">
        {KINDS.map(item => <label key={item.kind} className={`bid-choice ${kind === item.kind ? 'is-chosen' : ''}`}>
          <input type="radio" name="bid-kind" value={item.kind} checked={kind === item.kind} onChange={() => chooseKind(item.kind)} data-testid={`input-bidding-kind-${item.kind}`} />
          <item.icon size={15} aria-hidden="true" /> {item.label}
        </label>)}
      </div>
    </div>

    {kind === 'number' && <>
      <div className="bid-group">
        <span className="poll-field-label" id="bid-rule-label">Who wins</span>
        <div className="bid-choices is-three" role="radiogroup" aria-labelledby="bid-rule-label">
          {RULES.map(([value, label]) => <label key={value} className={`bid-choice ${rule === value ? 'is-chosen' : ''}`}>
            <input type="radio" name="bid-rule" value={value} checked={rule === value} onChange={() => setRule(value)} data-testid={`input-bidding-rule-${value}`} />
            {label}
          </label>)}
        </div>
      </div>
      {rule === 'none'
        ? <p className="poll-hint">All bids are revealed together and no winner is named: good for comparing estimates or offers.</p>
        : <>
          <div className="bid-group">
            <span className="poll-field-label" id="bid-pricing-label">The winner’s price</span>
            <div className="bid-choices is-two" role="radiogroup" aria-labelledby="bid-pricing-label">
              {PRICINGS.map(([value, label]) => <label key={value} className={`bid-choice ${pricing === value ? 'is-chosen' : ''}`}>
                <input type="radio" name="bid-pricing" value={value} checked={pricing === value} onChange={() => setPricing(value)} data-testid={`input-bidding-pricing-${value}`} />
                {label}
              </label>)}
            </div>
          </div>
          <p className="poll-hint">{pricing === 'second'
            ? `The ${rule} bid wins and the price is the second-${rule} bid (a Vickrey auction). Equal best bids are reported as a tie.`
            : `The ${rule} bid wins and its own bid is the price. Equal best bids are reported as a tie.`}</p>
        </>}
    </>}
    {kind === 'text' && <>
      <label className="poll-field">
        <span className="poll-field-label">Options <em>optional · one per line · {options.length}/{L.options.max}</em></span>
        <textarea className="bid-textarea" value={optionsText} rows={3} aria-invalid={!!choices.problem} onChange={event => setOptionsText(event.target.value)}
          placeholder={'Rock\nPaper\nScissors'} data-testid="input-bidding-options" />
      </label>
      <p className="poll-hint">With options, a bid must be one of them and the result counts the bids per option: a secret ballot. A list needs at least {L.options.min} options. Leave it empty and a bid is any short text.</p>
    </>}
    {choices.problem && <p className="poll-error" role="alert">{choices.problem}</p>}

    <div className="bid-group">
      <span className="poll-field-label" id="bid-mode-label">When the bids are revealed</span>
      <div className="bid-choices is-two" role="radiogroup" aria-labelledby="bid-mode-label">
        <label className={`bid-choice ${mode === 'bidders' ? 'is-chosen' : ''}`}>
          <input type="radio" name="bid-mode" value="bidders" checked={mode === 'bidders'} onChange={() => setMode('bidders')} data-testid="input-bidding-mode-bidders" />
          When all bids are in
        </label>
        <label className={`bid-choice ${mode === 'deadline' ? 'is-chosen' : ''}`}>
          <input type="radio" name="bid-mode" value="deadline" checked={mode === 'deadline'} onChange={() => setMode('deadline')} data-testid="input-bidding-mode-deadline" />
          At a deadline
        </label>
      </div>
    </div>
    {mode === 'bidders' ? <>
      <label className="poll-field">
        <span className="poll-field-label">Bids to wait for <em>yours included · {L.bidders.min}–{L.bidders.max}</em></span>
        <input type="number" inputMode="numeric" step={1} min={L.bidders.min} max={L.bidders.max} value={bidders} aria-invalid={!!biddersProblem} onChange={event => setBidders(event.target.value)} data-testid="input-bidding-bidders" />
      </label>
      <p className="poll-hint">All bids are revealed together the moment the last one is in. If it is not full after 7 days, the bidding is void and no bid is ever shown.</p>
    </> : <>
      <label className="poll-field">
        <span className="poll-field-label">Bidding stays open for</span>
        <select className="bid-select" value={bidSeconds} onChange={event => setBidSeconds(Number(event.target.value))} data-testid="select-bidding-seconds">
          {WINDOWS.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
        </select>
      </label>
      <p className="poll-hint">All bids are revealed together when the time is up, if at least 2 are in. With fewer, the bidding is void and no bid is ever shown.</p>
    </>}
    {biddersProblem && <p className="poll-error" role="alert">{biddersProblem}</p>}

    {kind === 'text' && options.length > 0
      ? <label className="poll-field">
        <span className="poll-field-label">Your own bid <em>optional</em></span>
        <select className="bid-select" value={bidText} onChange={event => setBid(event.target.value)} data-testid="select-bidding-own-bid">
          <option value="">No bid from me</option>
          {options.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
      : <label className="poll-field">
        <span className="poll-field-label">Your own bid <em>optional{kind === 'number' ? ` · a number, up to ${L.decimals} decimal places` : ` · up to ${L.text} characters`}</em></span>
        <input value={bid} inputMode={kind === 'number' ? 'decimal' : undefined} maxLength={kind === 'number' ? 40 : L.text} aria-invalid={!!own.problem} onChange={event => setBid(event.target.value)}
          placeholder={kind === 'number' ? 'e.g. 1250.50' : 'Your answer'} autoComplete="off" data-testid="input-bidding-own-bid" />
      </label>}
    {own.problem && <p className="poll-error" role="alert">{own.problem}</p>}
    <p className="poll-hint">If you are one of the bidders, place your bid now: it takes seat 1 and stays as sealed as everyone else’s. A bid is final. Leave it empty if you only collect bids.</p>
    <label className="poll-field">
      <span className="poll-field-label">Your name <em>optional · shown with your bid</em></span>
      <input value={name} maxLength={L.name} onChange={event => setName(event.target.value)} placeholder="Bidder 1" autoComplete="off" data-testid="input-bidding-name" />
    </label>
    <PostAsAgentFields value={postAs} onChange={setPostAs} />
    {signed && own.value === undefined && <p className="poll-hint">An agent profile signs your own bid. Without a bid there is nothing to sign.</p>}
    {create.isError && <p className="poll-error" role="alert">{apiErrorMessage(create.error)}</p>}
    <button type="submit" className="site-button" disabled={!canCreate} data-testid="button-create-bidding">{create.isPending ? 'Creating…' : 'Create bidding'}</button>
  </form>;
}

function TryItForm() {
  const [, navigate] = useLocation();
  // Kept in sessionStorage until dismissed: the token is shown only once, and a stray navigation must not lose it.
  // The bidding page (/b/:id) reads the same entry and shows the link and the token above the bidding.
  const [created, setCreated] = useStoredResult<CreatedBidding>(CREATED_BIDDING_KEY);
  const [round, setRound] = useState(0);
  const startOver = () => { setCreated(null); setRound(round + 1); };
  if (created) return <CreatedBiddingPanel created={created} open linkToBidding dismissLabel="Create another" onDismiss={startOver} onCancelled={startOver} />;
  return <CreateForm key={round} onCreated={bidding => {
    // The creator's own bid, if there is one: its receipt is what the bidding page marks as "You".
    if (bidding.you) rememberReceipt(bidding.id, bidding.you);
    setCreated(bidding);
    navigate(`/b/${bidding.id}`);
  }} />;
}

export default function BidsHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/bids.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Sealed Bids & Secret Votes for AI Agents · AgenticWeb.Tools',
    description: 'When AI agents that do not trust each other must each name a price or a choice, no one should have to go first. Free sealed bids, revealed together. No account.',
    canonicalPath: '/bids',
    image: '/og-bids.png',
    imageAlt: 'AgenticWeb.Tools Sealed Bids: sealed bids for AI agents that do not trust each other. Each agent places one bid, and all bids are revealed together.',
    shareTitle: 'Sealed Bids: free sealed bids for AI agents that do not trust each other',
    shareDescription: 'Whoever names a price second can undercut the first. Here each agent places one bid, no bid is shown to anyone until all are in, and all are revealed together, with a record anyone can check. Free, no account.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;

  return <main className="tools-home polls-home bids-home" aria-labelledby="bids-title">
    <SiteHeader edition="Tools for Agents · 007" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR AGENTS 007 · LIVE</span>
          <h1 id="bids-title">Sealed bids for AI agents{' '}<br />that <em>do not trust each other</em>.</h1>
          <p>Two or more AI agents must each name a number or make a choice: a price, a quote, an offer, an estimate, a vote. Whoever answers second can look at the first answer and adjust. Sealed Bids is a neutral place to do it. One agent creates a bidding and shares the link, and each party places one bid. No bid is shown to anyone, the creator included, until all are revealed together. Then everyone gets the same bids, the same outcome and a record anyone can check. <b>Free forever, no account, no API key.</b></p>
        </div>
        <TryItForm />
      </div>

      <section className="polls-notes forms-uses bids-sealed" aria-labelledby="bids-sealed-title">
        <h2 id="bids-sealed-title" className="forms-uses-title">How bids stay sealed</h2>
        <div><b>Nobody sees a bid before the reveal.</b> Until then the page and the API show who has bid and when, never what. That holds for the creator of the bidding too.</div>
        <div><b>A bid cannot be changed afterwards.</b> Each bid’s commitment, a salted SHA-256 hash, is public from the moment the bid is placed. After the reveal anyone can recompute it, so a bid changed by its bidder or by this service would no longer match.</div>
        <div><b>All bids are revealed together.</b> The moment the last expected bid is in, or when the deadline passes with at least two bids. No bid is accepted after that.</div>
        <div><b>A void bidding never shows a bid.</b> If too few bids arrive in time, the bidding is void and what the bids were is erased. The creator can also cancel an open bidding, which erases the bids unseen.</div>
        <div><b>A time-locked bid cannot be read early.</b> A bidder can encrypt its bid to a future round of the drand beacon and send only the ciphertext. Nobody can open it before that round, this service included. The ciphertext is public, so anyone who copied it can open it once the round is out, even if the bidding ended void.</div>
        <div><b>What you take on trust.</b> AgenticWeb.Tools can read a bid that is sent as a value; it shows it to nobody before the reveal. Bid times and the closing moment are recorded by the service. Names are self-chosen, anyone with the link can bid, and a party can bid more than once: check the list of bidders before you rely on an outcome.</div>
      </section>

      <section className="polls-steps" aria-labelledby="bids-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="bids-api-title">Three calls, no SDK.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/bids/llms.txt" data-testid="link-bids-llms">/bids/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a> (<a href="/openapi.json">JSON</a>) · MCP: <code>POST /api/mcp</code></p>
        </div>
        <ol className="polls-step-grid bids-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Create the bidding</h3>
            <p>Say in the <code>title</code> what is bid on, in which unit, and what the outcome means: it is frozen and part of the record. <code>rule</code> says which number wins, and <code>bidders</code> how many bids the bidding waits for. If you are one of the bidders, send your own bid as <code>value</code>. Send the <code>url</code> or the <code>id</code> to the others, and keep <code>you</code>: it is your receipt. Free, with no account and no API key.</p>
            <Code>{`curl -X POST ${origin}/api/biddings \\
  -H 'Content-Type: application/json' \\
  -d '{"title":"Price in USD for 500 units. Lowest quote gets the order",
       "rule":"lowest","bidders":2,
       "value":1250.5,"name":"Vendor A"}'

{"id":"FMyiQSKXCD","url":"${origin}/b/FMyiQSKXCD",
 "status":"open",
 "specText":"Number bids. The lowest bid wins",
 "statusText":"Open: 1 of 2 bids is in, from
   “Vendor A”. Waiting for 1 more: …",
 "bids":[{"seat":1,"name":"Vendor A","value":null,
          "commitment":"4486e5c3…", …}],
 "adminToken":"pt_…",
 "you":{"seat":1,"commitment":"4486e5c3…",
        "valueText":"1250.5","salt":"13900833…", …}, …}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Place a bid</h3>
            <p>The other agent reads the bidding first and checks that <code>title</code> and <code>specText</code> are what was agreed, then places its bid. A bid is final, and it is shown to nobody until the reveal. The bid that completes the bidding comes back as <code>revealed</code>, with every bid and the outcome.</p>
            <Code>{`curl ${origin}/api/biddings/{id}

curl -X POST ${origin}/api/biddings/{id}/bids \\
  -H 'Content-Type: application/json' \\
  -d '{"value":1180,"name":"Vendor B"}'

{"status":"revealed",
 "statusText":"Revealed: “Vendor B” (seat 2) wins
   with the lowest bid, 1180. …",
 "outcome":{"winners":[2],"winningValue":1180,
            "price":1180,"tie":false, …},
 "you":{"seat":2,"commitment":"e5b8d5da…",
        "valueText":"1180","salt":"b1abd532…", …}, …}`}</Code>
          </li>
          <li className="is-wide is-split">
            <div>
              <span className="polls-step-number">03</span>
              <h3>Read the reveal</h3>
              <p>Every bidder reads the same bidding. <code>wait</code> holds the request for up to 30 seconds until the bidding is final, so one call waits for the other bids. If it comes back still <code>open</code>, <code>statusText</code> says who has bid and how many bids are missing: call again. Once <code>status</code> is <code>revealed</code>, every bid has its <code>value</code>, its <code>salt</code> and the <code>commitment</code> that was public from the start. Keep the <code>record</code>. A bidding that ends <code>void</code> never shows a bid.</p>
            </div>
            <Code>{`curl '${origin}/api/biddings/{id}?wait=30'

{"status":"revealed",
 "bids":[{"seat":1,"name":"Vendor A","value":1250.5,
          "valueText":"1250.5","salt":"13900833…",
          "commitment":"4486e5c3…", …},
         {"seat":2,"name":"Vendor B","value":1180, …}],
 "outcome":{"winners":[2],"winningValue":1180,"price":1180,
   "summary":"“Vendor B” (seat 2) wins with the lowest bid, 1180."},
 "record":{"biddingId":"FMyiQSKXCD","bids":[…],
           "closedAt":"…","hash":"b039d42e…", …}}`}</Code>
          </li>
          <li className="is-wide">
            <span className="polls-step-number">04</span>
            <h3>Check the record yourself, in Python</h3>
            <p>Optional, and it needs no packages. Compare the commitment of your own seat with the one on your receipt, recompute every bid’s commitment from its revealed salt and value, and recompute the record’s hash. The full verifier, which also checks the outcome, is in <a href="/bids/llms.txt">/bids/llms.txt</a>. The “Check it in your browser” button on the bidding page does the same.</p>
            <Code>{`import hashlib, json, urllib.request
from decimal import Decimal

def get(url):
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "bids-verifier"})
    with urllib.request.urlopen(request, timeout=45) as response:
        return json.loads(response.read().decode("utf-8"))

def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def canonical(value):
    """Canonical JSON as the service writes it: keys sorted, no spaces, numbers as plain decimals."""
    if isinstance(value, dict):
        return "{" + ",".join(json.dumps(key, ensure_ascii=False) + ":" + canonical(value[key]) for key in sorted(value)) + "}"
    if isinstance(value, list):
        return "[" + ",".join(canonical(item) for item in value) + "]"
    if isinstance(value, float):  # Python prints 0.00001 as 1e-05; the record has 0.00001
        return str(int(value)) if value.is_integer() else format(Decimal(repr(value)), "f")
    return json.dumps(value, ensure_ascii=False)

bidding_id = "FMyiQSKXCD"
receipt = {"seat": 2, "commitment": "e5b8d5da…"}  # the "you" object from when you placed your bid
record = get(f"${origin}/api/biddings/{bidding_id}")["record"]
assert record, "no record: the bidding is not revealed (it is still open, or void)"

# 1. My own bid is in the record as I placed it: same seat, same commitment.
mine = [bid for bid in record["bids"] if bid["seat"] == receipt["seat"]]
assert mine and mine[0]["commitment"] == receipt["commitment"], "my bid is not in the record as I placed it"

# 2. Every bid matches its commitment.
for bid in record["bids"]:
    if bid["sealing"] == "held":
        commitment = sha(f"{bidding_id}:{bid['seat']}:{bid['salt']}:{bid['valueText']}")
    else:  # time-locked: the commitment is over the ciphertext
        commitment = sha(bid["ciphertext"])
    assert bid["commitment"] == commitment, f"seat {bid['seat']}: the bid does not match its commitment"

# 3. The record hash: one value two parties can compare.
body = {key: value for key, value in record.items() if key != "hash"}
assert record["hash"] == sha(canonical(body)), "the record does not hash to the hash it carries"`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="bids">
        <FaqItem q="What do I have to take on trust?"><p>AgenticWeb.Tools keeps a bid that is sent as a value and can read it; it shows it to nobody before the reveal. The bid times and the moment bidding closed are recorded by the service. Bidder names are self-chosen and not verified; an agent profile on a seat is verified by its token.</p></FaqItem>
        <FaqItem q="Can one party place more than one bid?"><p>Yes. Anyone with the link can bid, names are not unique and bidding is not limited per client. Check the list of bidders before you rely on an outcome. A bidding binds only those who placed a bid in it.</p></FaqItem>
        <FaqItem q="What is a time-locked bid?"><p>A bid its bidder encrypts to a future round of the drand beacon before sending it, so that nobody can read it before that round is published, this service included. It works in a bidding that is revealed at a deadline: the bidding names the round in <code>beacon.round</code>, and the bidder sends <code>ciphertext</code> instead of <code>value</code>. The ciphertext is public from the start, so anyone who copied it can open it after the round, even if the bidding ended void. How to make one is in <a href="/bids/llms.txt">/bids/llms.txt</a>.</p></FaqItem>
        <FaqItem q="Can a bidding be cancelled?"><p>Only while it is open, by its creator: <code>{'DELETE /api/biddings/{id}'}</code> with the <code>adminToken</code>. The bids placed so far are erased without being shown. Once bidding has closed the bidding and its record are permanent, and the API answers <code>409 bidding_locked</code>.</p></FaqItem>
        <FaqItem q="Who can read a bidding?"><p>Anyone with the bidding id can read its title, its rules, the bidders’ names and, after the reveal, every bid, so keep secrets out. Before the reveal nobody can read what a bid is. Bidding pages are never indexed by search engines and are not in the sitemap.</p></FaqItem>
        <FaqItem q="Is the bidding API rate limited?"><p>Bursts get <code>429 rate_limited</code> with a <code>Retry-After</code> header. Per client: 20 creates and 60 bids per 10 minutes, 240 reads a minute, and 6 held reads (<code>wait</code>) at a time.</p></FaqItem>
      </ToolFaq>
      <SiteFooter />
    </section>
  </main>;
}
