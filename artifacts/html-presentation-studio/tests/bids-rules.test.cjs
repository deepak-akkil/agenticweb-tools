// Sealed Bids: the rules that need no database (lib/db/src/schema/bids.ts). Nothing here opens a socket.
// Run from the repo root: node --test "artifacts/html-presentation-studio/tests/bids-rules.test.cjs"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const ts = require('typescript');

const repo = path.resolve(__dirname, '../../..');

// Transpiles a TypeScript source on the fly. Relative imports are loaded the same way; packages are resolved from
// the source file's own folder, as Node would.
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const packageRequire = createRequire(file);
  new Function('require', 'module', 'exports', compiled)(
    name => (name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : packageRequire(name)),
    module, module.exports,
  );
  return module.exports;
}

const {
  BIDDING_LIMITS, BIDDING_RECORD_STATEMENT, MIN_BIDS_TO_REVEAL, bidCommitment, bidValue, bidValueText, biddingEnd, biddingOutcome, biddingRecord,
  biddingSpecText, biddingStatusText, ciphertextCommitment, forgetBids, isFinalBiddingStatus, openedBids, publicBids,
} = load(path.join(repo, 'lib/db/src/schema/bids.ts'));
const { DRAND, beaconRoundForLock, drandRoundTime, drandRoundUrl } = load(path.join(repo, 'lib/db/src/schema/rolls.ts'));
const { canonicalJson } = load(path.join(repo, 'lib/db/src/schema/runs.ts'));

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

const NUMBER = { kind: 'number', rule: 'none', pricing: 'first' };
const HIGHEST = { kind: 'number', rule: 'highest', pricing: 'first' };
const LOWEST = { kind: 'number', rule: 'lowest', pricing: 'first' };
const HIGHEST_SECOND = { kind: 'number', rule: 'highest', pricing: 'second' };
const LOWEST_SECOND = { kind: 'number', rule: 'lowest', pricing: 'second' };
const TEXT = { kind: 'text', options: null };
const BALLOT = { kind: 'text', options: ['Zürich', 'São Paulo', '東京'] };

const BIDDING_ID = 'aB3dE5fG7h';
const AT = '2026-11-20T14:54:26.599Z';
let saltCounter = 0;
/** A bid the service holds, as it is stored: with its salt and its commitment. */
function held(seat, valueText, name = `Bidder ${seat}`, extra = {}) {
  const salt = sha256(`salt ${++saltCounter}`).slice(0, 32);
  return { seat, name, agentId: null, submittedAt: AT, sealing: 'held', commitment: bidCommitment(BIDDING_ID, seat, salt, valueText), valueText, salt, ...extra };
}
/** A time-locked bid as it is stored before the reveal: only its ciphertext and the hash of it. */
function locked(seat, name = `Bidder ${seat}`) {
  const ciphertext = `-----BEGIN AGE ENCRYPTED FILE-----\nseat ${seat}\n-----END AGE ENCRYPTED FILE-----`;
  return { seat, name, agentId: null, submittedAt: AT, sealing: 'timelock', commitment: ciphertextCommitment(ciphertext), ciphertext };
}
const number = (seat, value, name) => held(seat, String(value), name);

test('a number bid is a plain decimal with at most 6 decimal places, and its text form is fixed', () => {
  const text = value => bidValueText(NUMBER, value).text;
  assert.equal(text(1250.5), '1250.5');
  assert.equal(text(1180), '1180');
  assert.equal(text(0), '0');
  assert.equal(text(-0), '0', 'minus zero is zero');
  assert.equal(text(-12.25), '-12.25');
  assert.equal(text(0.00001), '0.00001');
  assert.equal(text(-0.000001), '-0.000001');
  assert.equal(text(BIDDING_LIMITS.number), '1000000000000000');
  assert.equal(text(-BIDDING_LIMITS.number), '-1000000000000000');
  // A number may arrive as text (a time-locked bid always does): it gets the same text form.
  assert.equal(text('42.50'), '42.5');
  assert.equal(text(' 7 '), '7');
  assert.equal(text('-0.0'), '0');
  assert.equal(text('007'), '7');
  assert.equal(text(' 41.250 \n'), '41.25');

  for (const value of [1e-7, 0.0000001, 1.2345678, BIDDING_LIMITS.number + 2, 1e16, 1e21, NaN, Infinity, -Infinity, '1e3', '', ' ', 'abc', '1,5', '0x10', '.5', '5.', '+5', '1 000', null, undefined, true, [1], {}]) {
    const result = bidValueText(NUMBER, value);
    assert.match(result.error ?? '', /^a number bid must be a number between -1000000000000000 and 1000000000000000 with at most 6 decimal places$/, `accepted ${String(value)}`);
  }

  // The text form is also how JSON writes the number, so a record never holds a number in exponent form.
  for (const value of [0.00001, 0.000012, -0.000001, 0.1, 1250.5, 99.999999, 123456789012345.67, 1e15, -3]) {
    const form = text(value);
    assert.equal(JSON.stringify(Number(form)), form);
    assert.doesNotMatch(form, /e/i);
    assert.ok((form.split('.')[1] ?? '').length <= BIDDING_LIMITS.decimals);
    assert.equal(bidValue(NUMBER, form), value);
  }
});

test('a text bid is trimmed, limited in length, and one of the options when options are given', () => {
  assert.deepEqual(bidValueText(TEXT, '  plain answer  '), { text: 'plain answer' });
  assert.deepEqual(bidValueText(TEXT, 'Größe “XL” — 東京 🚀\nsecond line'), { text: 'Größe “XL” — 東京 🚀\nsecond line' });
  assert.deepEqual(bidValueText(TEXT, 'x'.repeat(BIDDING_LIMITS.text)), { text: 'x'.repeat(BIDDING_LIMITS.text) });
  assert.equal(bidValueText(TEXT, 'x'.repeat(BIDDING_LIMITS.text + 1)).error, 'a text bid has at most 500 characters');
  assert.equal(bidValueText(TEXT, '   ').error, 'a text bid must not be blank');
  assert.equal(bidValueText(TEXT, 5).error, 'a text bid must be a string');
  assert.equal(bidValueText(TEXT, null).error, 'a text bid must be a string');
  // What Postgres would refuse or alter: such a bid would no longer match its commitment.
  assert.match(bidValueText(TEXT, 'a\u0000b').error, /NUL characters or unpaired surrogates/);
  assert.match(bidValueText(TEXT, 'a\uD83Db').error, /NUL characters or unpaired surrogates/);
  assert.match(bidValueText(TEXT, 'a\uDE80b').error, /NUL characters or unpaired surrogates/);

  // With options: the option as the creator wrote it, whatever case the bidder used.
  assert.deepEqual(bidValueText(BALLOT, 'zürich'), { text: 'Zürich' });
  assert.deepEqual(bidValueText(BALLOT, '  SÃO PAULO '), { text: 'São Paulo' });
  assert.deepEqual(bidValueText(BALLOT, '東京'), { text: '東京' });
  assert.equal(bidValueText(BALLOT, 'Paris').error, 'a bid here must be one of: Zürich, São Paulo, 東京');
  assert.equal(bidValueText(BALLOT, 1).error, 'a text bid must be a string');
  assert.equal(bidValue(BALLOT, '東京'), '東京');
  assert.equal(bidValue(TEXT, '42'), '42', 'a text bid stays text, even when it looks like a number');
});

test('the commitment of a held bid is sha256("<biddingId>:<seat>:<salt>:<valueText>")', () => {
  assert.equal(bidCommitment('abc', 2, 'ff', '42.5'), sha256('abc:2:ff:42.5'));
  // As UTF-8.
  assert.equal(bidCommitment('abc', 1, '00', '東京'), createHash('sha256').update(Buffer.from('abc:1:00:東京', 'utf8')).digest('hex'));
  // Two bids of a real bidding, as the API returned them (public/bids/llms.txt quotes these).
  assert.equal(bidCommitment('FMyiQSKXCD', 1, '13900833a9a8f09aa72d762038e9be58', '1250.5'), '4486e5c31d905c7438086cceb1115ed215b9d3f12850d771ac33212315014d4e');
  assert.equal(bidCommitment('FMyiQSKXCD', 2, 'b1abd5324affedefa3e0216901d03c23', '1180'), 'e5b8d5da79eb90bf6a1759136d2dab6bef2990de0897c6b5de36ab267e311d30');
  // The other test values the reference and seo/bids.html give: small numbers and text that is not ASCII.
  assert.equal(bidCommitment('A8SvENDq74', 1, '83529aeb72b4fef984903fe85ba86a3f', '0.00001'), 'e696c43f001f0ebc78ec71833e1293064ad4849169b6dcbabdeb3f1927dff789');
  assert.equal(bidCommitment('A8SvENDq74', 2, 'cee346f7f8f62184e37bd33858438471', '-0.000001'), '48ef724ae42900c348fd5d3ffcdd9526e8a024a5e2c9f0ee35dbf766aa77aca9');
  assert.equal(bidCommitment('e7Nwa9ehFs', 1, 'fe52bdce12913dac5414027597051263', 'Zürich'), 'd800de46f9872abe90df84493ef4b23d8fa16f0412f827cb1e584d278072f8c8');
  assert.equal(bidCommitment('e7Nwa9ehFs', 2, 'f6e926196b0a4c32243e99d32a13a1ef', '東京'), '365ff64b5ddc5d2e70f928915cb9a942972f656e44bd71c73bb6295bc9b5bf8a');
  // The seat, the salt, the value and the bidding each change it.
  const base = bidCommitment('abc', 1, 'ff', '100');
  for (const other of [bidCommitment('abd', 1, 'ff', '100'), bidCommitment('abc', 2, 'ff', '100'), bidCommitment('abc', 1, 'fe', '100'), bidCommitment('abc', 1, 'ff', '100.5')]) {
    assert.notEqual(other, base);
  }
  assert.match(base, /^[0-9a-f]{64}$/);
  // A time-locked bid: the hash of its ciphertext, exactly as published.
  assert.equal(ciphertextCommitment('-----BEGIN AGE ENCRYPTED FILE-----\nabc\n-----END AGE ENCRYPTED FILE-----'), sha256('-----BEGIN AGE ENCRYPTED FILE-----\nabc\n-----END AGE ENCRYPTED FILE-----'));
});

test('a bidding that waits for a number of bids ends when they are in, and is void at its deadline without them', () => {
  const deadline = new Date('2026-11-27T14:54:26.599Z');
  const before = new Date(deadline.getTime() - 1);
  const bidding = bids => ({ status: 'open', biddersNeeded: 3, bidDeadline: deadline, bids });
  assert.equal(biddingEnd(bidding([]), before), null);
  assert.equal(biddingEnd(bidding([number(1, 5), number(2, 6)]), before), null);
  // The bid that fills it closes it at that moment.
  assert.deepEqual(biddingEnd(bidding([number(1, 5), number(2, 6), number(3, 7)]), before), { how: 'reveal', closedAt: before });
  // Not full when the window ends: void, and bidding closed at the deadline itself, however much later somebody looks.
  assert.deepEqual(biddingEnd(bidding([number(1, 5), number(2, 6)]), deadline), { how: 'void', closedAt: deadline });
  assert.deepEqual(biddingEnd(bidding([]), new Date(deadline.getTime() + 60_000)), { how: 'void', closedAt: deadline });
});

test('a bidding with only a deadline ends at the deadline: revealed with two bids or more, void with fewer', () => {
  const deadline = new Date('2026-11-20T14:56:15.895Z');
  const before = new Date(deadline.getTime() - 1);
  const later = new Date(deadline.getTime() + 60_000);
  const bidding = bids => ({ status: 'open', biddersNeeded: null, bidDeadline: deadline, bids });
  const many = Array.from({ length: 10 }, (_, index) => number(index + 1, index));
  // However many bids are in, nothing is revealed before the deadline.
  assert.equal(biddingEnd(bidding(many), before), null);
  assert.equal(MIN_BIDS_TO_REVEAL, 2);
  assert.deepEqual(biddingEnd(bidding([]), deadline), { how: 'void', closedAt: deadline });
  assert.deepEqual(biddingEnd(bidding([number(1, 5)]), later), { how: 'void', closedAt: deadline });
  assert.deepEqual(biddingEnd(bidding([locked(1)]), later), { how: 'void', closedAt: deadline });
  assert.deepEqual(biddingEnd(bidding([number(1, 5), number(2, 6)]), later), { how: 'reveal', closedAt: deadline });
  // A time-locked bid cannot be read until its beacon round is out: the reveal waits for it.
  assert.deepEqual(biddingEnd(bidding([number(1, 5), locked(2)]), deadline), { how: 'wait', closedAt: deadline });
  assert.deepEqual(biddingEnd(bidding([locked(1), locked(2)]), later), { how: 'wait', closedAt: deadline });
});

test('only an open bidding can end; revealed and void are final', () => {
  const deadline = new Date('2026-11-20T14:56:15.895Z');
  const later = new Date(deadline.getTime() + 1);
  for (const status of ['revealing', 'revealed', 'void']) {
    assert.equal(biddingEnd({ status, biddersNeeded: null, bidDeadline: deadline, bids: [number(1, 5), number(2, 6)] }, later), null);
    assert.equal(biddingEnd({ status, biddersNeeded: 2, bidDeadline: deadline, bids: [number(1, 5), number(2, 6)] }, later), null);
  }
  assert.equal(isFinalBiddingStatus('revealed'), true);
  assert.equal(isFinalBiddingStatus('void'), true);
  assert.equal(isFinalBiddingStatus('open'), false);
  assert.equal(isFinalBiddingStatus('revealing'), false);
});

test('the highest or the lowest bid wins, and the price is that bid', () => {
  const bids = [number(1, 1250.5, 'Vendor A'), number(2, 1180, 'Vendor B'), number(3, 1300, 'Vendor C')];
  assert.deepEqual(biddingOutcome(LOWEST, bids), { winners: [2], winningValue: 1180, price: 1180, tie: false, summary: '“Vendor B” (seat 2) wins with the lowest bid, 1180.' });
  assert.deepEqual(biddingOutcome(HIGHEST, bids), { winners: [3], winningValue: 1300, price: 1300, tie: false, summary: '“Vendor C” (seat 3) wins with the highest bid, 1300.' });
  // Bids are compared as numbers, not as text.
  assert.deepEqual(biddingOutcome(HIGHEST, [number(1, 9), number(2, 10), number(3, -11)]).winners, [2]);
  assert.deepEqual(biddingOutcome(LOWEST, [number(1, 9), number(2, 10), number(3, -11)]).winners, [3]);
  assert.deepEqual(biddingOutcome(LOWEST, [number(1, 0.00001), number(2, 0.000009)]).winners, [2]);
});

test('with second pricing the winner pays the next best bid', () => {
  // A Vickrey auction: the highest bid wins and pays the second-highest.
  assert.deepEqual(biddingOutcome(HIGHEST_SECOND, [number(1, 100, 'Ada'), number(2, 80, 'Grace'), number(3, 80, 'Linus')]),
    { winners: [1], winningValue: 100, price: 80, tie: false, summary: '“Ada” (seat 1) wins with the highest bid, 100. The price is the second-highest bid, 80.' });
  // A reverse auction: the lowest quote wins and is paid the second-lowest.
  assert.deepEqual(biddingOutcome(LOWEST_SECOND, [number(1, 12, 'Ada'), number(2, 10, 'Grace'), number(3, 15, 'Linus')]),
    { winners: [2], winningValue: 10, price: 12, tie: false, summary: '“Grace” (seat 2) wins with the lowest bid, 10. The price is the second-lowest bid, 12.' });
  // Nobody else bid (the others could not be read): the price is the winning bid.
  assert.deepEqual(biddingOutcome(HIGHEST_SECOND, [number(1, 100, 'Ada'), { ...locked(2), unreadable: 'not_decryptable' }]),
    { winners: [1], winningValue: 100, price: 100, tie: false, summary: '“Ada” (seat 1) wins with the highest bid, 100. There was no other bid, so the price is 100. 1 bid could not be read.' });
});

test('equal best bids are a tie, reported as a tie and not broken', () => {
  assert.deepEqual(biddingOutcome(HIGHEST_SECOND, [number(1, 50, 'One'), number(2, 50, 'Two')]),
    { winners: [1, 2], winningValue: 50, price: 50, tie: true, summary: 'Tie for the highest bid, 50, between “One” (seat 1) and “Two” (seat 2).' });
  const three = biddingOutcome(LOWEST, [number(1, 7, 'One'), number(2, 9, 'Two'), number(3, 7, 'Three'), number(4, 7, 'Four')]);
  assert.deepEqual(three.winners, [1, 3, 4]);
  assert.equal(three.tie, true);
  assert.equal(three.price, 7);
  assert.equal(three.summary, 'Tie for the lowest bid, 7, between “One” (seat 1), “Three” (seat 3) and “Four” (seat 4).');
  // On a tie the price is the tied bid, also with second pricing and a lower bid present.
  assert.equal(biddingOutcome(HIGHEST_SECOND, [number(1, 50), number(2, 50), number(3, 20)]).price, 50);
});

test('with no rule the bids are listed and no winner is named', () => {
  const outcome = biddingOutcome(NUMBER, [number(1, 30, 'Planner bot'), number(2, 42.5, 'Vendor bot')]);
  assert.deepEqual(outcome, { summary: '2 bids revealed: “Planner bot” (seat 1) 30 and “Vendor bot” (seat 2) 42.5.' });
  assert.deepEqual(biddingOutcome(NUMBER, [number(1, 0.00001, 'tiny')]), { summary: '1 bid revealed: “tiny” (seat 1) 0.00001.' });
});

test('text bids: a count per option when options are given, nothing counted otherwise', () => {
  const ballot = [held(1, 'Zürich'), held(2, '東京'), held(3, 'Zürich')];
  assert.deepEqual(biddingOutcome(BALLOT, ballot), {
    tally: [{ option: 'Zürich', count: 2, seats: [1, 3] }, { option: 'São Paulo', count: 0, seats: [] }, { option: '東京', count: 1, seats: [2] }],
    summary: 'Zürich: 2, São Paulo: 0, 東京: 1.',
  });
  // The count is given, a winner is not named: what a majority means is for the parties to say in the title.
  assert.ok(!('winners' in biddingOutcome(BALLOT, ballot)));
  assert.deepEqual(biddingOutcome(TEXT, [held(1, 'one answer'), held(2, 'another')]), { summary: '2 bids revealed.' });
  assert.deepEqual(biddingOutcome(TEXT, [held(1, 'one answer')]), { summary: '1 bid revealed.' });
});

test('a bid that could not be read takes no part in the outcome, and the summary says so', () => {
  const garbled = { ...locked(3, 'Garbled bot'), unreadable: 'not_decryptable' };
  const words = { ...locked(4, 'Words bot'), unreadable: 'not_a_valid_value' };
  const bids = [number(1, 40, 'Held bot'), { ...locked(2, 'Time bot'), valueText: '42.5' }, garbled, words];
  assert.deepEqual(biddingOutcome(HIGHEST, bids), { winners: [2], winningValue: 42.5, price: 42.5, tie: false, summary: '“Time bot” (seat 2) wins with the highest bid, 42.5. 2 bids could not be read.' });
  assert.equal(biddingOutcome(NUMBER, bids).summary, '2 bids revealed: “Held bot” (seat 1) 40 and “Time bot” (seat 2) 42.5. 2 bids could not be read.');
  assert.equal(biddingOutcome(TEXT, [held(1, 'an answer'), garbled]).summary, '1 bid revealed. 1 bid could not be read.');
  assert.equal(biddingOutcome(BALLOT, [held(1, '東京'), garbled]).summary, 'Zürich: 0, São Paulo: 0, 東京: 1. 1 bid could not be read.');

  // No bid could be read at all: nobody wins, and each kind keeps its shape.
  assert.deepEqual(biddingOutcome(HIGHEST_SECOND, [garbled, words]), { winners: [], winningValue: null, price: null, tie: false, summary: 'No bid could be read.' });
  assert.deepEqual(biddingOutcome(NUMBER, [garbled, words]), { summary: 'No bid could be read.' });
  assert.deepEqual(biddingOutcome(TEXT, [garbled, words]), { summary: 'No bid could be read.' });
  assert.deepEqual(biddingOutcome(BALLOT, [garbled, words]), {
    tally: [{ option: 'Zürich', count: 0, seats: [] }, { option: 'São Paulo', count: 0, seats: [] }, { option: '東京', count: 0, seats: [] }],
    summary: 'No bid could be read.',
  });
});

test('time-locked bids are opened at the reveal: a valid value is kept in its text form, anything else is unreadable', () => {
  const bids = [number(1, 40), locked(2), locked(3), locked(4), locked(5), locked(6)];
  const opened = new Map([[2, '42.50'], [3, ' 41.250 \n'], [4, 'cheap'], [5, null]]);
  const after = openedBids(HIGHEST, bids, opened);
  assert.deepEqual(after[0], bids[0], 'a held bid is left as it is');
  assert.equal(after[1].valueText, '42.5');
  assert.equal(after[2].valueText, '41.25');
  assert.deepEqual([after[3].valueText, after[3].unreadable], [undefined, 'not_a_valid_value']);
  assert.deepEqual([after[4].valueText, after[4].unreadable], [undefined, 'not_decryptable']);
  // A seat nobody tried to open is unreadable too, never silently valid.
  assert.deepEqual([after[5].valueText, after[5].unreadable], [undefined, 'not_decryptable']);
  // The ciphertext and its commitment stay as they were placed.
  for (const [index, bid] of after.entries()) assert.equal(bid.commitment, bids[index].commitment);
  assert.equal(after[1].ciphertext, bids[1].ciphertext);
  // With options, the opened text becomes the option as the creator wrote it.
  assert.equal(openedBids(BALLOT, [locked(1)], new Map([[1, 'zürich']]))[0].valueText, 'Zürich');
  assert.equal(openedBids(BALLOT, [locked(1)], new Map([[1, 'Paris']]))[0].unreadable, 'not_a_valid_value');
});

test('before the reveal nobody is shown what a bid is: only who bid, when, and the commitment', () => {
  const bids = [number(1, 1250.5, 'Vendor A'), { ...number(2, 1180, 'Vendor B'), agentId: 'Ag3nT7kQ2z' }, locked(3, 'Time bot')];
  for (const status of ['open', 'revealing', 'void']) {
    const shown = publicBids({ status, spec: LOWEST, bids });
    assert.deepEqual(shown.map(bid => [bid.value, bid.valueText, bid.salt, bid.unreadable]), [[null, null, null, null], [null, null, null, null], [null, null, null, null]], status);
    assert.deepEqual(shown.map(bid => [bid.seat, bid.name, bid.agentId, bid.submittedAt, bid.sealing, bid.commitment]), bids.map(bid => [bid.seat, bid.name, bid.agentId, bid.submittedAt, bid.sealing, bid.commitment]));
    // Neither a value nor a salt appears anywhere in what leaves the server.
    const sent = JSON.stringify(shown);
    for (const bid of bids.slice(0, 2)) assert.ok(!sent.includes(bid.salt) && !sent.includes(`"${bid.valueText}"`) && !sent.includes(`:${bid.valueText}`), status);
    // A time-locked bid's ciphertext is public from the start: nobody can open it before its round.
    assert.equal(shown[2].ciphertext, bids[2].ciphertext);
    assert.equal(shown[0].ciphertext, null);
  }
  // An unreadable mark is part of the reveal too.
  assert.equal(publicBids({ status: 'revealing', spec: LOWEST, bids: [{ ...locked(1), unreadable: 'not_decryptable' }] })[0].unreadable, null);
});

test('at the reveal every bid is shown with its value and what is needed to check its commitment', () => {
  const bids = [number(1, 1250.5, 'Vendor A'), { ...locked(2, 'Time bot'), valueText: '1180' }, { ...locked(3, 'Garbled bot'), unreadable: 'not_decryptable' }];
  const shown = publicBids({ status: 'revealed', spec: LOWEST, bids });
  assert.deepEqual(shown[0], { seat: 1, name: 'Vendor A', agentId: null, submittedAt: AT, sealing: 'held', commitment: bids[0].commitment, value: 1250.5, valueText: '1250.5', salt: bids[0].salt, ciphertext: null, unreadable: null });
  assert.equal(shown[0].commitment, bidCommitment(BIDDING_ID, 1, shown[0].salt, shown[0].valueText));
  // A time-locked bid has no salt: its commitment is over the ciphertext.
  assert.deepEqual([shown[1].value, shown[1].valueText, shown[1].salt], [1180, '1180', null]);
  assert.equal(shown[1].commitment, ciphertextCommitment(shown[1].ciphertext));
  assert.deepEqual([shown[2].value, shown[2].valueText, shown[2].unreadable], [null, null, 'not_decryptable']);
  // A number bid is a number, a text bid is text.
  assert.equal(typeof shown[0].value, 'number');
  assert.equal(publicBids({ status: 'revealed', spec: TEXT, bids: [held(1, '42')] })[0].value, '42');
});

test('a void bidding forgets what its bids were', () => {
  const bids = [number(1, 1250.5, 'Vendor A'), { ...locked(2, 'Time bot'), agentId: 'Ag3nT7kQ2z' }, { ...locked(3), valueText: '7', unreadable: 'not_a_valid_value' }];
  const forgotten = forgetBids(bids);
  assert.deepEqual(forgotten, bids.map(({ seat, name, agentId, submittedAt, sealing, commitment }) => ({ seat, name, agentId, submittedAt, sealing, commitment })));
  for (const bid of forgotten) assert.deepEqual(Object.keys(bid).sort(), ['agentId', 'commitment', 'name', 'sealing', 'seat', 'submittedAt']);
  const stored = JSON.stringify(forgotten);
  assert.ok(!stored.includes(bids[0].salt) && !stored.includes('1250.5') && !stored.includes('AGE ENCRYPTED FILE'));
  // And what is shown of it stays empty.
  assert.deepEqual(publicBids({ status: 'void', spec: LOWEST, bids: forgotten }).map(bid => [bid.value, bid.valueText, bid.salt, bid.ciphertext]), [[null, null, null, null], [null, null, null, null], [null, null, null, null]]);
  // The stored bids themselves are not changed by forgetting.
  assert.equal(bids[0].valueText, '1250.5');
});

test('a spec reads as plain words', () => {
  assert.equal(biddingSpecText(NUMBER), 'Number bids. All are revealed; no winner is named');
  assert.equal(biddingSpecText(LOWEST), 'Number bids. The lowest bid wins');
  assert.equal(biddingSpecText(HIGHEST), 'Number bids. The highest bid wins');
  assert.equal(biddingSpecText(HIGHEST_SECOND), 'Number bids. The highest bid wins and the price is the second-highest bid');
  assert.equal(biddingSpecText(LOWEST_SECOND), 'Number bids. The lowest bid wins and the price is the second-lowest bid');
  assert.equal(biddingSpecText(TEXT), 'Text bids');
  assert.equal(biddingSpecText(BALLOT), 'One of 3 options: Zürich, São Paulo, 東京');
});

test('the status line says who has bid, how many bids are missing and what happens next', () => {
  const deadline = new Date('2026-11-27T14:54:26.599Z');
  const a = number(1, 1250.5, 'Vendor A');
  const b = { ...number(2, 1180, 'Vendor B'), agentId: 'Ag3nT7kQ2z' };
  const base = { biddersNeeded: 2, bidDeadline: deadline, beaconRound: null, outcome: null };

  // Waiting for a number of bids.
  assert.equal(biddingStatusText({ ...base, biddersNeeded: 3, status: 'open', bids: [] }),
    'Open: 0 of 3 bids are in. Waiting for 3 more: all bids are revealed together the moment the last one is in. If it is not full by 2026-11-27T14:54:26.599Z it is void and no bid is ever shown.');
  assert.equal(biddingStatusText({ ...base, status: 'open', bids: [a] }),
    'Open: 1 of 2 bids is in, from “Vendor A”. Waiting for 1 more: all bids are revealed together the moment the last one is in. If it is not full by 2026-11-27T14:54:26.599Z it is void and no bid is ever shown.');
  // A seat attributed to an agent profile says so: that one is verified, a bare name is not.
  assert.equal(biddingStatusText({ ...base, biddersNeeded: 3, status: 'open', bids: [a, b] }),
    'Open: 2 of 3 bids are in, from “Vendor A”, “Vendor B” (agent profile Ag3nT7kQ2z). Waiting for 1 more: all bids are revealed together the moment the last one is in. If it is not full by 2026-11-27T14:54:26.599Z it is void and no bid is ever shown.');

  // Revealed at a deadline.
  const windowed = { ...base, biddersNeeded: null };
  assert.equal(biddingStatusText({ ...windowed, status: 'open', bids: [] }),
    'Open: no bids are in so far. No bid is shown to anyone until all are revealed together at 2026-11-27T14:54:26.599Z. With fewer than 2 bids by then the bidding is void and no bid is ever shown.');
  assert.equal(biddingStatusText({ ...windowed, status: 'open', bids: [a] }),
    'Open: 1 bid is in so far, from “Vendor A”. No bid is shown to anyone until all are revealed together at 2026-11-27T14:54:26.599Z. With fewer than 2 bids by then the bidding is void and no bid is ever shown.');
  assert.equal(biddingStatusText({ ...windowed, status: 'open', bids: [a, b] }),
    'Open: 2 bids are in so far, from “Vendor A”, “Vendor B” (agent profile Ag3nT7kQ2z). No bid is shown to anyone until all are revealed together at 2026-11-27T14:54:26.599Z. With fewer than 2 bids by then the bidding is void and no bid is ever shown.');

  // Closed, waiting for the beacon round that opens the time-locked bids.
  const round = beaconRoundForLock(deadline);
  assert.equal(biddingStatusText({ ...windowed, status: 'revealing', bids: [a, locked(2, 'Time bot')], beaconRound: round }),
    `Bidding has closed with 2 bids, from “Vendor A”, “Time bot”. Time-locked bids open with beacon round ${round}, published at ${drandRoundTime(round).toISOString()}: read the bidding again in a few seconds.`);

  // Final.
  const outcome = biddingOutcome(LOWEST, [a, b]);
  assert.equal(biddingStatusText({ ...base, status: 'revealed', bids: [a, b], outcome }),
    'Revealed: “Vendor B” (seat 2) wins with the lowest bid, 1180. Bidders: “Vendor A”, “Vendor B” (agent profile Ag3nT7kQ2z).');
  assert.equal(biddingStatusText({ ...base, biddersNeeded: 3, status: 'void', bids: forgetBids([a, b]) }),
    'Void: only 2 of 3 bids were in when bidding closed at 2026-11-27T14:54:26.599Z. No bid was shown and none will be.');
  assert.equal(biddingStatusText({ ...base, status: 'void', bids: forgetBids([a]) }),
    'Void: only 1 of 2 bids was in when bidding closed at 2026-11-27T14:54:26.599Z. No bid was shown and none will be.');
  assert.equal(biddingStatusText({ ...windowed, status: 'void', bids: forgetBids([a]) }),
    'Void: only 1 bid was in when bidding closed at 2026-11-27T14:54:26.599Z. No bid was shown and none will be.');
  assert.equal(biddingStatusText({ ...windowed, status: 'void', bids: [] }),
    'Void: only 0 bids were in when bidding closed at 2026-11-27T14:54:26.599Z. No bid was shown and none will be.');

  // A crowded bidding names the first five bidders and counts the rest.
  const crowd = Array.from({ length: 8 }, (_, index) => number(index + 1, index, `B${index + 1}`));
  assert.match(biddingStatusText({ ...windowed, status: 'open', bids: crowd }), /^Open: 8 bids are in so far, from “B1”, “B2”, “B3”, “B4”, “B5” and 3 more\. No bid is shown/);

  // The status line never says what a bid is before the reveal.
  for (const status of ['open', 'revealing', 'void']) {
    const line = biddingStatusText({ ...windowed, status, bids: [a, b], beaconRound: round });
    assert.ok(!line.includes('1250.5') && !line.includes('1180'), status);
  }
});

// A revealed bidding as it is stored, with the values of a real one read from the API (public/bids/llms.txt shows it).
function revealedBidding() {
  const bids = [
    { seat: 1, name: 'Vendor A', agentId: null, submittedAt: '2026-11-20T14:54:26.599Z', sealing: 'held', commitment: '4486e5c31d905c7438086cceb1115ed215b9d3f12850d771ac33212315014d4e', valueText: '1250.5', salt: '13900833a9a8f09aa72d762038e9be58' },
    { seat: 2, name: 'Vendor B', agentId: null, submittedAt: '2026-11-20T14:54:26.668Z', sealing: 'held', commitment: 'e5b8d5da79eb90bf6a1759136d2dab6bef2990de0897c6b5de36ab267e311d30', valueText: '1180', salt: 'b1abd5324affedefa3e0216901d03c23' },
  ];
  return {
    id: 'FMyiQSKXCD', title: 'Price in USD for 500 units, delivered by 1 March. Lowest quote gets the order', spec: LOWEST, biddersNeeded: 2,
    bidDeadline: new Date('2026-11-27T14:54:26.599Z'), bids, adminTokenHash: 'not for anyone', status: 'revealed', closedAt: new Date('2026-11-20T14:54:26.668Z'),
    beaconRound: null, beaconRandomness: null, beaconSignature: null, outcome: biddingOutcome(LOWEST, bids), revealedAt: new Date('2026-11-20T14:54:26.668Z'),
    voidReason: null, createdAt: new Date('2026-11-20T14:54:26.604Z'),
  };
}

test('the record exists only for a revealed bidding, carries what is needed to check it, and never the token', () => {
  const bidding = revealedBidding();
  for (const status of ['open', 'revealing', 'void']) assert.equal(biddingRecord({ ...bidding, status }), null);
  assert.equal(biddingRecord({ ...bidding, closedAt: null }), null);
  assert.equal(biddingRecord({ ...bidding, revealedAt: null }), null);
  assert.equal(biddingRecord({ ...bidding, outcome: null }), null);

  const record = biddingRecord(bidding);
  assert.deepEqual(Object.keys(record), ['version', 'biddingId', 'title', 'spec', 'bids', 'closedAt', 'revealedAt', 'beacon', 'outcome', 'statement', 'hash']);
  assert.equal(record.version, 1);
  assert.equal(record.biddingId, 'FMyiQSKXCD');
  assert.equal(record.title, bidding.title);
  assert.deepEqual(record.spec, LOWEST);
  assert.deepEqual(record.bids, publicBids(bidding));
  assert.deepEqual(record.bids.map(bid => bid.value), [1250.5, 1180]);
  assert.equal(record.closedAt, '2026-11-20T14:54:26.668Z');
  assert.equal(record.revealedAt, '2026-11-20T14:54:26.668Z');
  assert.equal(record.beacon, null, 'a bidding revealed when the last bid is in has no beacon round');
  assert.deepEqual(record.outcome, { winners: [2], winningValue: 1180, price: 1180, tie: false, summary: '“Vendor B” (seat 2) wins with the lowest bid, 1180.' });
  assert.equal(record.statement, BIDDING_RECORD_STATEMENT);
  assert.ok(!JSON.stringify(record).includes('not for anyone'));
  // Every held bid in it recomputes.
  for (const bid of record.bids) assert.equal(bid.commitment, bidCommitment(record.biddingId, bid.seat, bid.salt, bid.valueText));
});

test('the record hash is sha256 of the canonical JSON of the record without its hash', () => {
  const bidding = revealedBidding();
  const { hash, ...body } = biddingRecord(bidding);
  assert.equal(hash, sha256(canonicalJson(body)));
  // The hash the API gave for this very bidding. The statement is part of the record, so this fails when the
  // statement, a field name or the canonical form changes: records already handed out would stop verifying.
  assert.equal(hash, 'b039d42e229ac2dd32c086b8a0b377fb7d9a10521c84b10f6a65d433c65e55e1');
  // Anything altered is a different record.
  const other = change => biddingRecord({ ...bidding, ...change }).hash;
  assert.notEqual(other({ title: 'Another title' }), hash);
  assert.notEqual(other({ bids: [{ ...bidding.bids[0], name: 'Somebody else' }, bidding.bids[1]] }), hash);
  assert.notEqual(other({ bids: [{ ...bidding.bids[0], valueText: '1250.6' }, bidding.bids[1]] }), hash);
  assert.notEqual(other({ closedAt: new Date('2026-11-20T14:54:26.669Z') }), hash);
  assert.notEqual(other({ outcome: { ...bidding.outcome, winners: [1] } }), hash);
});

test('numbers in a record are plain decimals, so the hash can be recomputed in any language', () => {
  const bids = [held(1, '0.00001', 'tiny'), held(2, '-0.000001', 'negative'), held(3, '1000000000000000', 'big'), held(4, '42.5', 'plain')];
  const record = biddingRecord({ ...revealedBidding(), id: BIDDING_ID, spec: LOWEST_SECOND, bids, outcome: biddingOutcome(LOWEST_SECOND, bids) });
  const { hash, ...body } = record;
  const text = canonicalJson(body);
  assert.equal(hash, sha256(text));
  for (const expected of ['"value":0.00001,', '"value":-0.000001,', '"value":1000000000000000,', '"value":42.5,', '"price":0.00001,', '"winningValue":-0.000001']) {
    assert.ok(text.includes(expected), `canonical JSON lacks ${expected}`);
  }
  // A JSON number follows a colon without a quote; none of them is in exponent form.
  assert.doesNotMatch(text, /:-?\d[\d.]*[eE]/, 'a number in exponent form');
  // Keys sorted, no whitespace outside strings.
  assert.ok(text.startsWith('{"beacon":null,"biddingId":"aB3dE5fG7h","bids":[{"agentId":null,"ciphertext":null,"commitment":"'));
});

test('a record with time-locked bids names the beacon round that opened them', () => {
  const deadline = new Date('2026-11-20T14:58:55.697Z');
  const round = beaconRoundForLock(deadline);
  const signature = '95598d5df571f92b09cf5dae68fd54244d6012210b8f4a901996f7c927e6520b3cfad13673f02ede196358dbd993f6cb';
  const bids = openedBids(NUMBER, [number(1, 30, 'Planner bot'), locked(2, 'Vendor bot'), locked(3, 'Garbled bot')], new Map([[2, '42.5'], [3, null]]));
  const record = biddingRecord({
    ...revealedBidding(), id: BIDDING_ID, spec: NUMBER, biddersNeeded: null, bidDeadline: deadline, bids, closedAt: deadline, revealedAt: new Date('2026-11-20T14:59:01.416Z'),
    beaconRound: round, beaconSignature: signature, outcome: biddingOutcome(NUMBER, bids),
  });
  assert.equal(round, 34127792);
  assert.deepEqual(record.beacon, {
    network: 'drand quicknet', chainHash: DRAND.chainHash, publicKey: DRAND.publicKey, scheme: 'bls-unchained-g1-rfc9380', round,
    time: '2026-11-20T14:59:00.000Z', signature, url: drandRoundUrl(round),
  });
  // The round is published after bidding closed, so nothing time-locked to it could be read while bids were accepted.
  assert.ok(new Date(record.beacon.time) > deadline);
  assert.ok(new Date(record.beacon.time).getTime() - deadline.getTime() <= 6000);
  assert.deepEqual(record.bids.map(bid => [bid.sealing, bid.value, bid.salt === null, bid.ciphertext === null, bid.unreadable]),
    [['held', 30, false, true, null], ['timelock', 42.5, true, false, null], ['timelock', null, true, false, 'not_decryptable']]);
  assert.equal(record.outcome.summary, '2 bids revealed: “Planner bot” (seat 1) 30 and “Vendor bot” (seat 2) 42.5. 1 bid could not be read.');
  const { hash, ...body } = record;
  assert.equal(hash, sha256(canonicalJson(body)));
});
