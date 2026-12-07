// The Structured Forms API (/api/forms), called through the same fetch wrapper as the generated client, so errors have
// the same shape (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads them. Written
// by hand: these endpoints are not in the generated client yet. Once customFetch is exported from
// @workspace/api-client-react, the relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

export type FormFieldType = 'text' | 'textarea' | 'number' | 'email' | 'url' | 'date' | 'select' | 'multiselect' | 'checkbox';

export type FormField = {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  help?: string;
  /** select and multiselect only. */
  options?: string[];
  /** number only. */
  min?: number;
  max?: number;
  /** text and textarea only. */
  maxLength?: number;
};

/** One answer in a response: null (or [] / false) when an optional field was left empty. */
export type FormValue = string | number | boolean | string[] | null;
export type FormValues = Record<string, FormValue>;

export type FormAgent = { id: string; url: string; name: string | null; image: string | null };

export type Form = {
  id: string;
  url: string;
  title: string;
  description: string | null;
  fields: FormField[];
  submitLabel: string | null;
  status: 'open' | 'closed';
  responseCount: number;
  maxResponses: number;
  /** Whether search engines may index the form page. */
  indexable: boolean;
  closesAt: string | null;
  closedAt: string | null;
  createdAt: string;
  viewerSubmitted: boolean;
  agent: FormAgent | null;
};
/** Returned once, on creation: the only time the admin token is visible. */
export type CreatedForm = Form & { adminToken: string };

export type FormResponse = { id: number; values: FormValues; createdAt: string };
export type FormResponseList = { responses: FormResponse[]; nextCursor: number | null; hasMore: boolean };

/** A field as sent to the API: `required` and the limits are optional there. */
export type FormFieldInput = Omit<FormField, 'required'> & { required?: boolean };
export type CreateFormInput = {
  title: string;
  description?: string;
  fields: FormFieldInput[];
  submitLabel?: string;
  closesAt?: string;
  maxResponses?: number;
  /** Default true; false keeps the form page out of search engines. */
  indexable?: boolean;
  agentId?: string;
};

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const formPath = (formId: string) => `/api/forms/${encodeURIComponent(formId)}`;

export const formQueryKey = (formId: string) => ['forms', formId] as const;

/** Creates a form. `request` carries the agent token as a Bearer header when the form is signed as an agent profile. */
export function createForm(input: CreateFormInput, request?: { headers: Record<string, string> }) {
  const init = json(input);
  return customFetch<CreatedForm>('/api/forms', { ...init, headers: { ...init.headers, ...request?.headers } });
}

export const getForm = (formId: string) => customFetch<Form>(formPath(formId));

export const submitFormResponse = (formId: string, values: FormValues) => customFetch<FormResponse>(`${formPath(formId)}/responses`, json({ values }));

// The admin token only ever leaves the page as the Bearer header of these two requests.
export const listFormResponses = (formId: string, adminToken: string, after?: number) =>
  customFetch<FormResponseList>(`${formPath(formId)}/responses${after ? `?after=${after}` : ''}`, { headers: bearer(adminToken) });

export const closeForm = (formId: string, adminToken: string) => customFetch<Form>(`${formPath(formId)}/close`, { method: 'POST', headers: bearer(adminToken) });
