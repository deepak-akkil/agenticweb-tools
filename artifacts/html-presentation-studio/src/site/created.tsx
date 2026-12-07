import { useCallback, useRef, useState } from 'react';
import { Check, Copy, Download, KeyRound } from 'lucide-react';

const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** A site path with the app's base, for plain <a> links (e.g. target="_blank") that wouter's <Link> doesn't handle. */
export const sitePath = (path: string) => `${base}${path}`;

/** Copies text. Falls back to a hidden textarea + execCommand where the async clipboard API is missing or blocked
 *  (in-app webviews, insecure origins). Resolves false when both fail. */
export async function copyText(value: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall through to the legacy path */ }
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

/** Copy state for a button: 'copied' for a moment after success, 'failed' until the next try. */
export function useCopy() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async (value: string) => {
    const copied = await copyText(value);
    setState(copied ? 'copied' : 'failed');
    if (copied) setTimeout(() => setState('idle'), 1600);
    return copied;
  };
  return { state, copy };
}

/** A labelled value with a copy button. When copying fails the value is selected, so it can be copied by hand. */
export function CopyField({ label, value, secret, testId, onCopied }: { label: string; value: string; secret?: boolean; testId: string; onCopied?: () => void }) {
  const { state, copy } = useCopy();
  const code = useRef<HTMLElement>(null);
  const onCopy = async () => {
    if (await copy(value)) { onCopied?.(); return; }
    const selection = window.getSelection();
    if (!code.current || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(code.current);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  return <div className={`poll-copy-field ${secret ? 'is-secret' : ''}`}>
    <span className="poll-field-label">{secret && <KeyRound size={11} />} {label}</span>
    <div><code ref={code} data-testid={testId}>{value}</code><button type="button" onClick={onCopy} aria-label={`Copy ${label}`}>{state === 'copied' ? <Check size={13} /> : <Copy size={13} />}</button></div>
    {state === 'failed' && <p className="poll-copy-failed" role="alert">Couldn’t copy automatically. The text is selected: copy it by hand.</p>}
  </div>;
}

/** A created poll, question or profile with its shown-once token, kept in sessionStorage (this tab only) until it is
 *  dismissed, so opening the public page, going back or reloading doesn't lose the token. */
export function useStoredResult<T>(key: string) {
  const [value, setValue] = useState<T | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) as T : null;
    } catch {
      return null;
    }
  });
  const store = useCallback((next: T | null) => {
    setValue(next);
    try {
      if (next === null) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, JSON.stringify(next));
    } catch { /* storage unavailable: the result still shows until the page is left */ }
  }, [key]);
  return [value, store] as const;
}

function downloadTextFile(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Saves the link, id and secret token as a small text file: the token can't be shown again. */
export function CredentialsButton({ fileName, lines, onSaved, testId }: { fileName: string; lines: [label: string, value: string][]; onSaved?: () => void; testId: string }) {
  return <button type="button" className="site-button secondary" data-testid={testId} onClick={() => {
    downloadTextFile(fileName, `${lines.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\nKeep the token secret. It is stored only as a hash and can't be shown again.\n`);
    onSaved?.();
  }}><Download size={13} /> Download credentials</button>;
}

/** True when it is safe to drop a shown-once token: it was copied or downloaded, or the person confirms. */
export function confirmDiscardToken(saved: boolean, what: string) {
  return saved || window.confirm(`The ${what} token can’t be shown again. Continue without saving it?`);
}
