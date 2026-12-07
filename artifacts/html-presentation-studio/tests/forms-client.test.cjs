const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The page-side helpers (src/forms/formValues.ts) and, to check the two agree, the validators the API runs
// (api-server/src/routes/forms.ts). The server file also builds the Express router, so everything it imports that
// the pure functions don't need is replaced by a do-nothing stand-in.
const serverSrc = path.resolve(__dirname, '../../api-server/src');
const standIn = new Proxy(function () {}, { get: () => standIn, apply: () => standIn });
const REAL_FILES = new Set([path.join(serverSrc, 'routes/forms.ts'), path.join(serverSrc, 'lib/public-api.ts'), path.resolve(__dirname, '../src/forms/formValues.ts')]);
const REAL_PACKAGES = new Set(['zod', 'node:crypto']);
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(name => {
    if (REAL_PACKAGES.has(name)) return require(name);
    const target = name.startsWith('.') ? path.resolve(path.dirname(file), `${name}.ts`) : null;
    return target && REAL_FILES.has(target) ? load(target) : standIn;
  }, module, module.exports);
  return module.exports;
}

const { answerValue, readAnswers, emptyAnswers, rangeHint, scaleSteps, serverProblem, keyFromLabel, draftOptions, draftFields } = load(path.resolve(__dirname, '../src/forms/formValues.ts'));
const { parseFormDefinition, parseFormValues } = load(path.join(serverSrc, 'routes/forms.ts'));

const FIELDS = parseFormDefinition({
  title: 'Delivery details',
  fields: [
    { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 10 },
    { key: 'notes', label: 'Notes', type: 'textarea' },
    { key: 'boxes', label: 'Boxes', type: 'number', min: 1, max: 10 },
    { key: 'email', label: 'Email', type: 'email' },
    { key: 'site', label: 'Site', type: 'url' },
    { key: 'day', label: 'Day', type: 'date' },
    { key: 'size', label: 'Size', type: 'select', options: ['S', 'M', 'L'] },
    { key: 'days', label: 'Days', type: 'multiselect', options: ['Mon', 'Tue', 'Wed'] },
    { key: 'agree', label: 'I agree', type: 'checkbox' },
  ],
}).form.fields;
const field = key => FIELDS.find(item => item.key === key);
const required = key => ({ ...field(key), required: true });

// ---- Filling a form in ----

test('an untouched form has an empty answer of the right kind for every field', () => {
  assert.deepEqual(emptyAnswers(FIELDS), { name: '', notes: '', boxes: '', email: '', site: '', day: '', size: '', days: [], agree: false });
});

test('answers become API values: text trimmed, numbers parsed, empty optional fields null', () => {
  const { values, problems } = readAnswers(FIELDS, {
    name: '  Ada ', notes: '', boxes: ' 2.5 ', email: 'ada@example.com', site: 'https://example.com', day: '2026-12-01', size: 'M', days: ['Wed', 'Mon'], agree: true,
  });
  assert.deepEqual(problems, {});
  assert.deepEqual(values, {
    name: 'Ada', notes: null, boxes: 2.5, email: 'ada@example.com', site: 'https://example.com', day: '2026-12-01', size: 'M', days: ['Wed', 'Mon'], agree: true,
  });
  assert.deepEqual(readAnswers(FIELDS, { ...emptyAnswers(FIELDS), name: 'Ada' }).values, {
    name: 'Ada', notes: null, boxes: null, email: null, site: null, day: null, size: null, days: [], agree: false,
  });
});

test('each problem is reported under its field, and its value is held back', () => {
  const { values, problems } = readAnswers(FIELDS, { ...emptyAnswers(FIELDS), boxes: 'three', email: 'ada@', day: '2026-02-30' });
  assert.deepEqual(Object.keys(problems), ['name', 'boxes', 'email', 'day']);
  assert.match(problems.name, /required/);
  assert.match(problems.boxes, /number/);
  assert.match(problems.email, /email address/);
  assert.match(problems.day, /YYYY-MM-DD/);
  for (const key of Object.keys(problems)) assert.equal(key in values, false);
});

test('required fields: blank text, no choice, nothing ticked', () => {
  assert.match(answerValue(required('name'), '   ').problem, /required/);
  assert.match(answerValue(required('size'), '').problem, /Choose an option/);
  assert.match(answerValue(required('days'), []).problem, /at least one/);
  assert.match(answerValue(required('agree'), false).problem, /Tick this box/);
  assert.match(answerValue(required('boxes'), '').problem, /required/);
  assert.match(answerValue(required('name'), undefined).problem, /required/);
  // Zero is an answer.
  assert.deepEqual(answerValue({ ...required('boxes'), min: 0 }, '0'), { value: 0 });
});

test('numbers are read strictly, then held to min and max', () => {
  const boxes = field('boxes');
  for (const [typed, value] of [['3', 3], ['+4', 4], ['2.50', 2.5], ['7.', 7], [' 10 ', 10]]) assert.deepEqual(answerValue(boxes, typed), { value }, typed);
  for (const typed of ['three', '1,5', '1e3', '0x10', '--1', '1 2', '.', 'Infinity', '9'.repeat(400)]) assert.match(answerValue(boxes, typed).problem, /Enter a number/, typed);
  assert.match(answerValue(boxes, '0').problem, /1 or more/);
  assert.match(answerValue(boxes, '10.01').problem, /10 or less/);
  assert.deepEqual(answerValue({ ...boxes, min: -5 }, '-.5'), { value: -0.5 });
});

test('a number field says the range it accepts before the person types', () => {
  assert.equal(rangeHint(field('boxes')), 'A number from 1 to 10.');
  assert.equal(rangeHint({ ...field('boxes'), max: undefined }), 'A number, 1 or more.');
  assert.equal(rangeHint({ ...field('boxes'), min: undefined }), 'A number, 10 or less.');
  assert.equal(rangeHint({ ...field('boxes'), min: undefined, max: undefined }), null);
  assert.equal(rangeHint({ ...field('boxes'), min: 0, max: 0 }), 'A number from 0 to 0.');
  assert.equal(rangeHint(field('name')), null);
});

test('a small whole-number range is offered as buttons; anything else stays a text box', () => {
  assert.deepEqual(scaleSteps(field('boxes')), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(scaleSteps({ ...field('boxes'), min: 0, max: 10 }), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(scaleSteps({ ...field('boxes'), min: -2, max: 2 }), [-2, -1, 0, 1, 2]);
  assert.equal(scaleSteps({ ...field('boxes'), min: 1, max: 12 }), null);
  assert.equal(scaleSteps({ ...field('boxes'), min: 0.5, max: 5 }), null);
  assert.equal(scaleSteps({ ...field('boxes'), min: 3, max: 3 }), null);
  assert.equal(scaleSteps({ ...field('boxes'), max: undefined }), null);
  assert.equal(scaleSteps(field('name')), null);
});

test('the "not a number" message uses the field\'s own range when it has one', () => {
  assert.equal(answerValue(field('boxes'), 'Pretty good').problem, 'Enter a number from 1 to 10.');
  assert.equal(answerValue({ ...field('boxes'), max: undefined }, 'lots').problem, 'Enter a number, like 12 or 12.5.');
});

test('a server refusal is placed on the field it names', () => {
  assert.deepEqual(serverProblem('values.email: must be an email address', FIELDS), { key: 'email', text: 'This answer must be an email address.' });
  assert.equal(serverProblem('values.nope: this form has no such field', FIELDS), null);
  assert.equal(serverProblem('values: must be an object of field key to value', FIELDS), null);
  assert.equal(serverProblem('Too many requests. Try again later.', FIELDS), null);
  assert.equal(serverProblem(undefined, FIELDS), null);
});

// The page and the API each validate; they must not disagree, or a person would be told a field is fine and then
// have the whole form refused (or the other way round).
test('whatever the page accepts, the API stores unchanged; whatever the page refuses, the API refuses too', () => {
  const samples = {
    name: ['Ada', '  Ada  ', 'x'.repeat(10), 'x'.repeat(11), ''],
    notes: ['', 'one\ntwo', 'x'.repeat(5000), 'x'.repeat(5001)],
    boxes: ['', '1', '10', '0', '11', '2.5', 'two'],
    email: ['', 'ada@example.com', ' ada@example.co.uk ', 'ada', 'ada@example', 'a b@example.com', `${'a'.repeat(250)}@b.co`],
    site: ['', 'https://example.com/a?b=1', 'http://localhost:3000', 'example.com', 'ftp://example.com', 'javascript:alert(1)', 'https://a b.com'],
    day: ['', '2026-12-01', '2028-02-29', '2025-02-29', '2026-13-01', '01/12/2026'],
    size: ['', 'S', 'L', 'XL'],
    days: [[], ['Mon'], ['Wed', 'Mon', 'Tue']],
    agree: [false, true],
  };
  let checked = 0;
  for (const base of FIELDS) {
    for (const isRequired of [false, true]) {
      const one = { ...base, required: isRequired };
      for (const answer of samples[one.key]) {
        const read = answerValue(one, answer);
        if ('value' in read) {
          const stored = parseFormValues([one], { [one.key]: read.value });
          assert.equal(stored.ok, true, `${one.key} ${JSON.stringify(answer)}: ${stored.message}`);
          assert.deepEqual(stored.values[one.key], read.value);
        } else if (one.type !== 'number' || answer === '' || Number.isFinite(Number(answer))) {
          // What a client without the page's checks would send: the answer as typed (numbers as numbers).
          const raw = one.type === 'number' && answer !== '' ? Number(answer) : answer;
          assert.equal(parseFormValues([one], { [one.key]: raw }).ok, false, `${one.key} ${JSON.stringify(answer)} should be refused`);
        }
        checked++;
      }
    }
  }
  assert.ok(checked > 80);
});

// ---- Building a form ----

test('a field key is made from its label and fits the API pattern', () => {
  const cases = {
    'Full name': 'full_name',
    '  Which day works for delivery?  ': 'which_day_works_for_delivery',
    'E-mail (work)': 'e_mail_work',
    'Café préféré': 'cafe_prefere',
    '3 dates that work': 'field_3_dates_that_work',
    '日付': 'field',
    '???': 'field',
    'ALL CAPS': 'all_caps',
  };
  for (const [label, key] of Object.entries(cases)) assert.equal(keyFromLabel(label), key, label);
  const long = keyFromLabel('A very long label that goes on and on well past the forty characters a key may have');
  assert.equal(long.length <= 40, true);
  assert.match(long, /^[a-z][a-z0-9_]{0,39}$/);
  assert.equal(long.endsWith('_'), false);
});

test('repeated labels get numbered keys that still fit', () => {
  assert.equal(keyFromLabel('Name', ['name']), 'name_2');
  assert.equal(keyFromLabel('Name', ['name', 'name_2']), 'name_3');
  const base = 'x'.repeat(40);
  const second = keyFromLabel(base, [base]);
  assert.equal(second, `${'x'.repeat(38)}_2`);
  assert.equal(second.length, 40);
});

test('options are read one per line, without blanks', () => {
  assert.deepEqual(draftOptions(' Mon \r\n\nTue\n   \nWed, Thu'), ['Mon', 'Tue', 'Wed, Thu']);
  assert.deepEqual(draftOptions(''), []);
});

test('builder rows become a definition the API accepts', () => {
  const { fields, problem } = draftFields([
    { label: ' Full name ', type: 'text', required: true, options: '' },
    { label: '', type: 'date', required: false, options: '' },
    { label: 'Which days work?', type: 'multiselect', required: true, options: 'Mon\nTue\n\nWed' },
    { label: 'Full name', type: 'email', required: false, options: 'ignored for email' },
  ]);
  assert.equal(problem, null);
  assert.deepEqual(fields, [
    { key: 'full_name', label: 'Full name', type: 'text', required: true },
    { key: 'which_days_work', label: 'Which days work?', type: 'multiselect', required: true, options: ['Mon', 'Tue', 'Wed'] },
    { key: 'full_name_2', label: 'Full name', type: 'email', required: false },
  ]);
  assert.equal(parseFormDefinition({ title: 'Delivery', fields }).ok, true);
});

test('the builder says what still stops a form from being created', () => {
  const row = (label, type = 'text', options = '') => ({ label, type, required: false, options });
  assert.match(draftFields([row(''), row('   ')]).problem, /at least one field/);
  assert.match(draftFields([row('Size', 'select', 'S')]).problem, /“Size” needs at least two options/);
  assert.match(draftFields([row('Size', 'select', 'S\ns')]).problem, /same option twice/);
  assert.match(draftFields([row('Size', 'select', `S\n${'x'.repeat(101)}`)]).problem, /longer than 100/);
  assert.match(draftFields([row('Size', 'multiselect', Array.from({ length: 21 }, (_, i) => `o${i}`).join('\n'))]).problem, /more than 20 options/);
  // The first problem is the one reported.
  assert.match(draftFields([row('A', 'select', ''), row('B', 'select', 'x\nx')]).problem, /“A” needs/);
  assert.equal(draftFields([row('Size', 'select', 'S\nM')]).problem, null);
});
