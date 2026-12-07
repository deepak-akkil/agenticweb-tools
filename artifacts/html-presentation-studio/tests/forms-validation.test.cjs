const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The validators under test are the ones the API runs (api-server/src/routes/forms.ts). That file also builds the
// Express router, so everything it imports that the pure functions don't need is replaced by a do-nothing stand-in.
const serverSrc = path.resolve(__dirname, '../../api-server/src');
const standIn = new Proxy(function () {}, { get: () => standIn, apply: () => standIn });
const REAL_FILES = new Set([path.join(serverSrc, 'routes/forms.ts'), path.join(serverSrc, 'lib/public-api.ts')]);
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

const { sensitiveTerm, parseFormDefinition, parseFormValues, isFormClosed } = load(path.join(serverSrc, 'routes/forms.ts'));

const text = (key = 'name', extra = {}) => ({ key, label: 'Your name', type: 'text', ...extra });
const define = (fields, extra = {}) => parseFormDefinition({ title: 'Delivery details', fields, ...extra });
const refusal = (result, pattern, error = 'invalid_input') => {
  assert.equal(result.ok, false, `expected a refusal matching ${pattern}`);
  assert.equal(result.error, error);
  assert.match(result.message, pattern);
};

// ---- sensitiveTerm ----

test('the sensitive matcher catches every kind of secret a form must not ask for', () => {
  const asks = {
    'a password': ['Password', 'your PASSWORD please', 'pass word', 'pass-word', 'Passcode', 'Wi-Fi passphrase', 'account_password', 'One-time password'],
    'a PIN': ['PIN', 'Card pin', 'pin_code', 'Enter your PIN number'],
    'card details': ['CVV', 'cvc', 'CVV2', 'Card number', 'credit card no', 'card_number', 'CVV/CVC'],
    'a social security or national id number': ['Social Security Number', 'SSN', 'social_security', 'National ID', 'national identity number', 'National Insurance number'],
    'a seed or recovery phrase': ['Seed phrase', 'recovery phrase', 'wallet seed-phrase', 'mnemonic phrase', 'secret phrase'],
    'a private key': ['Private key', 'private_key', 'your private keys'],
    'a one-time or verification code': ['One-time code', 'one_time_code', 'OTP', 'Verification code', '2FA code', 'two-factor code', 'SMS code', 'security code', 'auth_code', 'backup codes', 'login code'],
  };
  for (const [kind, samples] of Object.entries(asks)) {
    for (const sample of samples) assert.equal(sensitiveTerm(sample), kind, sample);
  }
});

test('the sensitive matcher works on whole words, so ordinary labels pass', () => {
  for (const label of [
    'Delivery address', 'Postal code', 'Pincode', 'Which dates work for you?', 'Passport country', 'Shipping notes',
    'Pinned message', 'Spinning class time', 'Opinion', 'Compass word', 'Discount code', 'Country code', 'Postcode',
    'Preferred card colour', 'Number of guests', 'Keynote title', 'Phone number', 'National holiday', 'Private notes',
    'Key contact', 'Topic', 'Phrase you would search for', 'One time only?', 'Authentication method you prefer',
  ]) assert.equal(sensitiveTerm(label), null, label);
});

// ---- parseFormDefinition ----

test('a valid definition is trimmed, and defaults are filled in', () => {
  const result = parseFormDefinition({
    title: '  Confirm delivery  ',
    description: '  ',
    submitLabel: ' Send ',
    fields: [
      { key: 'full_name', label: ' Full name ', type: 'text', required: true, help: ' As on the parcel ' },
      { key: 'notes', label: 'Notes', type: 'textarea', maxLength: 300 },
      { key: 'boxes', label: 'Boxes', type: 'number', min: 1, max: 10 },
      { key: 'size', label: 'Size', type: 'select', options: [' S ', 'M', 'L'] },
      { key: 'days', label: 'Days', type: 'multiselect', options: ['Mon', 'Tue'] },
      { key: 'agree', label: 'I agree', type: 'checkbox' },
    ],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.form, {
    title: 'Confirm delivery',
    description: null,
    submitLabel: 'Send',
    closesAt: null,
    maxResponses: 100,
    indexable: true,
    agentId: undefined,
    fields: [
      { key: 'full_name', label: 'Full name', type: 'text', required: true, help: 'As on the parcel', maxLength: 2000 },
      { key: 'notes', label: 'Notes', type: 'textarea', required: false, maxLength: 300 },
      { key: 'boxes', label: 'Boxes', type: 'number', required: false, min: 1, max: 10 },
      { key: 'size', label: 'Size', type: 'select', required: false, options: ['S', 'M', 'L'] },
      { key: 'days', label: 'Days', type: 'multiselect', required: false, options: ['Mon', 'Tue'] },
      { key: 'agree', label: 'I agree', type: 'checkbox', required: false },
    ],
  });
});

test('title, description, submitLabel and maxResponses are bounded', () => {
  refusal(parseFormDefinition({ fields: [text()] }), /^title: /);
  refusal(define([text()], { title: '   ' }), /^title: must not be blank/);
  refusal(define([text()], { title: 'x'.repeat(201) }), /^title: /);
  refusal(define([text()], { description: 'x'.repeat(2001) }), /^description: /);
  refusal(define([text()], { submitLabel: 'x'.repeat(41) }), /^submitLabel: /);
  refusal(define([text()], { maxResponses: 0 }), /^maxResponses: /);
  refusal(define([text()], { maxResponses: 1001 }), /^maxResponses: /);
  refusal(define([text()], { maxResponses: 2.5 }), /^maxResponses: /);
  refusal(define([text()], { closesAt: 'next tuesday' }), /^closesAt: /);
  refusal(define([text()], { agentId: 'no!' }), /^agentId: /);
  assert.equal(define([text()], { maxResponses: 1000 }).form.maxResponses, 1000);
  // The form page is indexable unless its creator says otherwise.
  assert.equal(define([text()]).form.indexable, true);
  assert.equal(define([text()], { indexable: false }).form.indexable, false);
  refusal(define([text()], { indexable: 'no' }), /^indexable: /);
  refusal(parseFormDefinition(null), /./);
  refusal(parseFormDefinition('title'), /./);
});

test('a form has 1-20 fields with unique, well-formed keys', () => {
  refusal(define([]), /^fields: /);
  refusal(define(Array.from({ length: 21 }, (_, i) => text(`f${i}`))), /^fields: /);
  assert.equal(define(Array.from({ length: 20 }, (_, i) => text(`f${i}`))).ok, true);
  refusal(define([text('a'), text('b'), text('a')]), /^fields\.2\.key: "a" is used by more than one field/);
  for (const key of ['', 'Name', '1st', '_x', 'a-b', 'a b', 'é', 'a'.repeat(41)]) refusal(define([text(key)]), /^fields\.0\.key: /);
  for (const key of ['a', 'a1', 'full_name', 'a'.repeat(40), 'constructor']) assert.equal(define([text(key)]).ok, true, key);
});

test('field labels, help and types are checked', () => {
  refusal(define([text('a', { label: '  ' })]), /^fields\.0\.label: must not be blank/);
  refusal(define([text('a', { label: 'x'.repeat(201) })]), /^fields\.0\.label: /);
  refusal(define([text('a', { help: 'x'.repeat(301) })]), /^fields\.0\.help: /);
  refusal(define([text('a', { required: 'yes' })]), /^fields\.0\.required: /);
  refusal(define([text('a', { type: 'file' })]), /^fields\.0\.type: must be one of text, textarea/);
  // There is no password field type.
  refusal(define([text('a', { type: 'password' })]), /^fields\.0\.type: must be one of/);
  // A property the API does not know is refused, not silently dropped.
  refusal(define([text('a', { pattern: '^\\d+$' })]), /^fields\.0: .*pattern/);
});

test('options are required for select types and refused for the others', () => {
  const select = (options, type = 'select') => define([{ key: 'pick', label: 'Pick one', type, ...(options ? { options } : {}) }]);
  refusal(select(undefined), /^fields\.0\.options: required for select and multiselect/);
  refusal(select(undefined, 'multiselect'), /^fields\.0\.options: required/);
  refusal(select(['only one']), /^fields\.0\.options: /);
  refusal(select(Array.from({ length: 21 }, (_, i) => `o${i}`)), /^fields\.0\.options: /);
  refusal(select(['a', 'x'.repeat(101)]), /^fields\.0\.options\.1: /);
  refusal(select(['a', '   ']), /^fields\.0\.options: must not be blank/);
  refusal(select(['Yes', 'yes ']), /^fields\.0\.options: must be distinct/);
  refusal(select(['a', 7]), /^fields\.0\.options\.1: /);
  assert.equal(select(Array.from({ length: 20 }, (_, i) => `o${i}`)).ok, true);
  for (const type of ['text', 'textarea', 'number', 'email', 'url', 'date', 'checkbox']) {
    refusal(define([{ key: 'a', label: 'A', type, options: ['x', 'y'] }]), /^fields\.0\.options: only for select and multiselect/);
  }
});

test('min and max belong to number fields; maxLength to text fields, within its cap', () => {
  refusal(define([text('a', { min: 1 })]), /^fields\.0\.min: only for number/);
  refusal(define([text('a', { type: 'date', max: 1 })]), /^fields\.0\.max: only for number/);
  refusal(define([text('a', { type: 'number', min: 5, max: 4 })]), /^fields\.0\.min: must not be greater than max/);
  refusal(define([text('a', { type: 'number', min: '1' })]), /^fields\.0\.min: /);
  assert.equal(define([text('a', { type: 'number', min: -2.5, max: -2.5 })]).ok, true);

  refusal(define([text('a', { type: 'email', maxLength: 10 })]), /^fields\.0\.maxLength: only for text and textarea/);
  refusal(define([text('a', { maxLength: 2001 })]), /^fields\.0\.maxLength: at most 2000 for text/);
  refusal(define([text('a', { type: 'textarea', maxLength: 5001 })]), /^fields\.0\.maxLength: /);
  refusal(define([text('a', { maxLength: 0 })]), /^fields\.0\.maxLength: /);
  refusal(define([text('a', { maxLength: 10.5 })]), /^fields\.0\.maxLength: /);
  assert.equal(define([text('a', { type: 'textarea', maxLength: 5000 })]).form.fields[0].maxLength, 5000);
  assert.equal(define([text('a', { type: 'textarea' })]).form.fields[0].maxLength, 5000);
});

test('a form that asks for a secret is refused with sensitive_field, naming where', () => {
  refusal(define([text()], { title: 'Reset your password' }), /^title: a form must not ask for a password/, 'sensitive_field');
  refusal(define([text('card_number', { label: 'Long number' })]), /^fields\.0\.key: a form must not ask for card details/, 'sensitive_field');
  refusal(define([text('a'), text('code', { label: 'Verification code from your phone' })]), /^fields\.1\.label: .*one-time or verification code/, 'sensitive_field');
  refusal(define([text('a', { label: 'Wallet seed phrase' })]), /seed or recovery phrase/, 'sensitive_field');
  // Only the title, keys and labels are matched: a description or help text may say what not to enter.
  assert.equal(define([text('a', { help: 'Never your password.' })], { description: 'We will never ask for a password.' }).ok, true);
});

// ---- parseFormValues ----

const FIELDS = define([
  { key: 'name', label: 'Name', type: 'text', required: true, maxLength: 10 },
  { key: 'notes', label: 'Notes', type: 'textarea' },
  { key: 'boxes', label: 'Boxes', type: 'number', min: 1, max: 10 },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'site', label: 'Site', type: 'url' },
  { key: 'day', label: 'Day', type: 'date' },
  { key: 'size', label: 'Size', type: 'select', options: ['S', 'M', 'L'] },
  { key: 'days', label: 'Days', type: 'multiselect', options: ['Mon', 'Tue', 'Wed'] },
  { key: 'agree', label: 'I agree', type: 'checkbox' },
]).form.fields;
const submit = values => parseFormValues(FIELDS, { name: 'Ada', ...values });
const accepted = (values, key) => {
  const result = submit(values);
  assert.equal(result.ok, true, result.message);
  return result.values[key];
};

test('a full response is trimmed and returned in field order', () => {
  const result = parseFormValues(FIELDS, {
    agree: true, days: ['Wed', 'Mon'], size: 'M', day: '2026-12-01', site: ' https://example.com/a ', email: ' ada@example.com ',
    boxes: 3, notes: ' line one\nline two ', name: '  Ada  ',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(result.values), ['name', 'notes', 'boxes', 'email', 'site', 'day', 'size', 'days', 'agree']);
  assert.deepEqual(result.values, {
    name: 'Ada', notes: 'line one\nline two', boxes: 3, email: 'ada@example.com', site: 'https://example.com/a',
    day: '2026-12-01', size: 'M', days: ['Wed', 'Mon'], agree: true,
  });
});

test('optional fields left empty come back as null, [] or false', () => {
  assert.deepEqual(parseFormValues(FIELDS, { name: 'Ada' }).values, {
    name: 'Ada', notes: null, boxes: null, email: null, site: null, day: null, size: null, days: [], agree: false,
  });
  assert.deepEqual(submit({ notes: '  ', boxes: null, email: '', site: null, day: '', size: '', days: [], agree: false }).values, {
    name: 'Ada', notes: null, boxes: null, email: null, site: null, day: null, size: null, days: [], agree: false,
  });
});

test('values must be an object, and keys the form does not have are refused', () => {
  for (const input of [undefined, null, 'name=Ada', 7, ['Ada']]) refusal(parseFormValues(FIELDS, input), /^values: must be an object/);
  refusal(submit({ nmae: 'typo' }), /^values\.nmae: this form has no such field/);
  refusal(parseFormValues(FIELDS, JSON.parse('{"name":"Ada","__proto__":{"x":1}}')), /^values\.__proto__: /);
  // A key that only exists on Object.prototype is not a value the person gave.
  const [field] = define([text('constructor', { required: true })]).form.fields;
  refusal(parseFormValues([field], {}), /^values\.constructor: is required/);
});

test('required fields must be filled in; a required checkbox must be ticked', () => {
  refusal(parseFormValues(FIELDS, {}), /^values\.name: is required/);
  refusal(parseFormValues(FIELDS, { name: '   ' }), /^values\.name: is required/);
  refusal(parseFormValues(FIELDS, { name: null }), /^values\.name: is required/);
  const required = define([
    { key: 'agree', label: 'I agree', type: 'checkbox', required: true },
    { key: 'days', label: 'Days', type: 'multiselect', options: ['Mon', 'Tue'], required: true },
    { key: 'boxes', label: 'Boxes', type: 'number', required: true },
  ]).form.fields;
  refusal(parseFormValues(required, { agree: false, days: ['Mon'], boxes: 0 }), /^values\.agree: must be checked/);
  refusal(parseFormValues(required, { agree: true, days: [], boxes: 0 }), /^values\.days: is required/);
  refusal(parseFormValues(required, { agree: true, days: ['Mon'] }), /^values\.boxes: is required/);
  // Zero is an answer, not an empty field.
  assert.deepEqual(parseFormValues(required, { agree: true, days: ['Mon'], boxes: 0 }).values, { agree: true, days: ['Mon'], boxes: 0 });
});

test('text is checked for type, length and line breaks', () => {
  refusal(submit({ name: 12 }), /^values\.name: must be a string/);
  refusal(submit({ name: 'x'.repeat(11) }), /^values\.name: must be at most 10 characters/);
  refusal(submit({ name: 'two\nlines' }), /^values\.name: must be a single line/);
  // Length is counted after trimming.
  assert.equal(accepted({ name: `  ${'x'.repeat(10)}  ` }, 'name'), 'x'.repeat(10));
  refusal(submit({ notes: 'x'.repeat(5001) }), /^values\.notes: must be at most 5000 characters/);
  assert.equal(accepted({ notes: 'x'.repeat(5000) }, 'notes').length, 5000);
  refusal(submit({ notes: ['a'] }), /^values\.notes: must be a string/);
});

test('numbers must be real JSON numbers within min and max', () => {
  for (const bad of ['3', '', true, [3], {}]) refusal(submit({ boxes: bad }), /^values\.boxes: must be a number/);
  refusal(submit({ boxes: 0 }), /^values\.boxes: must be at least 1/);
  refusal(submit({ boxes: 10.5 }), /^values\.boxes: must be at most 10/);
  assert.equal(accepted({ boxes: 1 }, 'boxes'), 1);
  assert.equal(accepted({ boxes: 2.5 }, 'boxes'), 2.5);
  assert.equal(accepted({ boxes: 10 }, 'boxes'), 10);
});

test('email, url and date values are checked for shape', () => {
  for (const bad of ['ada', 'ada@', '@example.com', 'ada@example', 'a da@example.com', 'a@b@c.com', 5, `${'a'.repeat(250)}@b.co`]) {
    refusal(submit({ email: bad }), /^values\.email: must be an email address/);
  }
  assert.equal(accepted({ email: 'ada.l+tag@mail.example.co.uk' }, 'email'), 'ada.l+tag@mail.example.co.uk');

  for (const bad of ['example.com', 'ftp://example.com', 'javascript:alert(1)', 'mailto:a@b.co', 'http://', 'https://a b.com', 9, `https://example.com/${'a'.repeat(2048)}`]) {
    refusal(submit({ site: bad }), /^values\.site: must be an http:\/\/ or https:\/\/ URL/);
  }
  assert.equal(accepted({ site: 'http://localhost:3000/x?y=1#z' }, 'site'), 'http://localhost:3000/x?y=1#z');

  for (const bad of ['01/12/2026', '2026-1-5', '2026-13-01', '2026-02-30', '2025-02-29', '2026-12-01T10:00:00Z', 20261201]) {
    refusal(submit({ day: bad }), /^values\.day: must be a date as YYYY-MM-DD/);
  }
  assert.equal(accepted({ day: '2028-02-29' }, 'day'), '2028-02-29');
});

test('select takes one of the options; multiselect a list of them without repeats', () => {
  for (const bad of ['XL', 's', ['S'], 1, true]) refusal(submit({ size: bad }), /^values\.size: must be one of the options/);
  assert.equal(accepted({ size: 'L' }, 'size'), 'L');

  for (const bad of ['Mon', ['Mon', 'Fri'], [1], [['Mon']], {}]) refusal(submit({ days: bad }), /^values\.days: must be a list of the options/);
  refusal(submit({ days: ['Mon', 'Mon'] }), /^values\.days: must not repeat an option/);
  assert.deepEqual(accepted({ days: ['Tue', 'Mon', 'Wed'] }, 'days'), ['Tue', 'Mon', 'Wed']);
});

test('a checkbox is true or false', () => {
  for (const bad of ['true', 'on', 1, 0, []]) refusal(submit({ agree: bad }), /^values\.agree: must be true or false/);
  assert.equal(accepted({ agree: true }, 'agree'), true);
});

// ---- isFormClosed ----

test('a form is closed by hand, by its closing time, or when it is full', () => {
  const now = new Date('2026-11-11T12:00:00Z');
  const form = { closedAt: null, closesAt: null, maxResponses: 3 };
  assert.equal(isFormClosed(form, 0, now), false);
  assert.equal(isFormClosed(form, 2, now), false);
  assert.equal(isFormClosed(form, 3, now), true);
  assert.equal(isFormClosed({ ...form, closedAt: new Date('2026-11-01T00:00:00Z') }, 0, now), true);
  assert.equal(isFormClosed({ ...form, closesAt: new Date('2026-11-11T12:00:00Z') }, 0, now), true);
  assert.equal(isFormClosed({ ...form, closesAt: new Date('2026-11-11T12:00:01Z') }, 0, now), false);
});
