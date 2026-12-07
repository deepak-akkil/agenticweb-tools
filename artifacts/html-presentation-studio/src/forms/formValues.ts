import type { FormField, FormFieldInput, FormFieldType, FormValue, FormValues } from './api';

// Pure helpers for the two form pages: turning what a person typed into the JSON the API takes, with a message per
// field, and turning the try-it builder's rows into a form definition. The API (api-server/src/routes/forms.ts)
// validates everything again and has the final say; the checks here mirror its rules so that people see a problem
// next to the field before anything is sent. tests/forms-client.test.cjs checks the two agree.

// ---- Filling a form in ----

/** What a person has entered so far: text as typed, the ticked options of a multiselect, a checkbox's state. */
export type Answer = string | string[] | boolean;
export type Answers = Record<string, Answer>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX = 254;
const URL_MAX = 2048;
const TEXT_MAX: Record<'text' | 'textarea', number> = { text: 2000, textarea: 5000 };

export function emptyAnswer(field: FormField): Answer {
  return field.type === 'checkbox' ? false : field.type === 'multiselect' ? [] : '';
}

export function emptyAnswers(fields: FormField[]): Answers {
  return Object.fromEntries(fields.map(field => [field.key, emptyAnswer(field)]));
}

function isCalendarDate(text: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Date.UTC rolls 2026-02-30 over into March, so a real date is one that comes back unchanged.
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isWebUrl(text: string) {
  if (/\s/.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
  } catch {
    return false;
  }
}

/** The range a number field accepts, said before the person types ("A number from 1 to 20."), or null when it has none. */
export function rangeHint(field: FormField) {
  if (field.type !== 'number') return null;
  if (field.min !== undefined && field.max !== undefined) return `A number from ${field.min} to ${field.max}.`;
  if (field.min !== undefined) return `A number, ${field.min} or more.`;
  if (field.max !== undefined) return `A number, ${field.max} or less.`;
  return null;
}

// 1-5, 1-10 and 0-10 ratings all fit; anything wider is clearer as a typed number.
const SCALE_MAX_STEPS = 11;

/**
 * The whole numbers to offer as a row of buttons, for a number field with a small whole-number range (a 1-10 rating),
 * or null to show a text box. The answer is still the number as text, so it is read and checked like a typed one.
 */
export function scaleSteps(field: FormField): number[] | null {
  if (field.type !== 'number' || field.min === undefined || field.max === undefined) return null;
  const { min, max } = field;
  if (!Number.isInteger(min) || !Number.isInteger(max) || max <= min || max - min + 1 > SCALE_MAX_STEPS) return null;
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

/** One field's answer as the value the API takes, or what the person should fix. */
export function answerValue(field: FormField, answer: Answer | undefined): { value: FormValue } | { problem: string } {
  const problem = (text: string) => ({ problem: text });
  if (field.type === 'checkbox') {
    if (answer === true) return { value: true };
    return field.required ? problem('Tick this box to continue.') : { value: false };
  }
  if (field.type === 'multiselect') {
    const chosen = (Array.isArray(answer) ? answer : []).filter(option => field.options?.includes(option));
    return field.required && !chosen.length ? problem('Choose at least one option.') : { value: chosen };
  }

  const text = typeof answer === 'string' ? answer.trim() : '';
  if (!text) return field.required ? problem(field.type === 'select' ? 'Choose an option.' : 'This field is required.') : { value: null };
  switch (field.type) {
    case 'text':
    case 'textarea': {
      const max = field.maxLength ?? TEXT_MAX[field.type];
      return text.length > max ? problem(`Keep this to ${max} characters or fewer.`) : { value: text };
    }
    case 'email':
      return text.length <= EMAIL_MAX && EMAIL_PATTERN.test(text) ? { value: text } : problem('Enter an email address, like name@example.com.');
    case 'url':
      return text.length <= URL_MAX && isWebUrl(text) ? { value: text } : problem('Enter a full link that starts with https:// or http://.');
    case 'date':
      return isCalendarDate(text) ? { value: text } : problem('Enter a date as YYYY-MM-DD.');
    case 'number': {
      const number = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN;
      // The example must fit the field: "like 12" is no help when only 1 to 10 is accepted.
      if (!Number.isFinite(number)) return problem(field.min !== undefined && field.max !== undefined ? `Enter a number from ${field.min} to ${field.max}.` : 'Enter a number, like 12 or 12.5.');
      if (field.min !== undefined && number < field.min) return problem(`Enter ${field.min} or more.`);
      if (field.max !== undefined && number > field.max) return problem(`Enter ${field.max} or less.`);
      return { value: number };
    }
    case 'select':
      return field.options?.includes(text) ? { value: text } : problem('Choose one of the options.');
  }
}

/** Every answer as API values, plus the problems by field key. Send the values only when there are no problems. */
export function readAnswers(fields: FormField[], answers: Answers) {
  const values: FormValues = {};
  const problems: Record<string, string> = {};
  for (const field of fields) {
    const read = answerValue(field, Object.hasOwn(answers, field.key) ? answers[field.key] : undefined);
    if ('problem' in read) problems[field.key] = read.problem;
    else values[field.key] = read.value;
  }
  return { values, problems };
}

/** The API names the field in a refused response ("values.email: must be an email address"): which field, and what. */
export function serverProblem(message: string | undefined, fields: FormField[]) {
  const match = /^values\.([a-z][a-z0-9_]*): (.+)$/.exec(message ?? '');
  if (!match || !fields.some(field => field.key === match[1])) return null;
  return { key: match[1]!, text: `This answer ${match[2]}.` };
}

// ---- Building a form (the try-it panel) ----

export const FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  text: 'Short text',
  textarea: 'Long text',
  number: 'Number',
  email: 'Email',
  url: 'Link (URL)',
  date: 'Date',
  select: 'Choose one',
  multiselect: 'Choose several',
  checkbox: 'Checkbox',
};

export const MAX_FIELDS = 20;
export const MAX_OPTIONS = 20;

/** One row of the builder. `options` is the textarea's text, one option per line. */
export type FieldDraft = { label: string; type: FormFieldType; required: boolean; options: string };

export const takesOptions = (type: FormFieldType) => type === 'select' || type === 'multiselect';

/** A field key from its label ("Delivery date" -> delivery_date), made unique among the keys already taken. */
export function keyFromLabel(label: string, taken: Iterable<string> = []) {
  const used = new Set(taken);
  // Accents are dropped (é -> e); anything else that is not a-z, 0-9 becomes an underscore.
  let key = label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(key)) key = key ? `field_${key}` : 'field';
  key = key.slice(0, 40).replace(/_+$/, '');
  let unique = key;
  for (let n = 2; used.has(unique); n++) unique = `${key.slice(0, 40 - String(n).length - 1)}_${n}`;
  return unique;
}

export function draftOptions(text: string) {
  return text.split(/\r?\n/).map(option => option.trim()).filter(Boolean);
}

/**
 * The builder's rows as API fields. Rows with no label are left out, like blank options in the poll form. `problem`
 * says what still stops the form from being created, or is null.
 */
export function draftFields(drafts: FieldDraft[]): { fields: FormFieldInput[]; problem: string | null } {
  const fields: FormFieldInput[] = [];
  let problem: string | null = null;
  for (const draft of drafts) {
    const label = draft.label.trim();
    if (!label) continue;
    const field: FormFieldInput = { key: keyFromLabel(label, fields.map(item => item.key)), label, type: draft.type, required: draft.required };
    if (takesOptions(draft.type)) {
      const options = draftOptions(draft.options);
      if (options.length < 2) problem ??= `“${label}” needs at least two options, one per line.`;
      else if (options.length > MAX_OPTIONS) problem ??= `“${label}” has more than ${MAX_OPTIONS} options.`;
      else if (options.some(option => option.length > 100)) problem ??= `“${label}” has an option longer than 100 characters.`;
      else if (new Set(options.map(option => option.toLowerCase())).size !== options.length) problem ??= `“${label}” lists the same option twice.`;
      field.options = options;
    }
    fields.push(field);
  }
  if (!fields.length) problem ??= 'Add at least one field with a label.';
  return { fields, problem };
}
