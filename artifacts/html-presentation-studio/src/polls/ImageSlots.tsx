import { useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_BYTES = 2 * 1024 * 1024;
const LABELS = ['A', 'B'] as const;

const isHttpsUrl = (value: string) => {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
};

/** Why a slot's value can't be sent, or null: the API takes an https URL or an uploaded image only. */
export function imageSlotProblem(value: string) {
  if (!value || value.startsWith('data:') || isHttpsUrl(value)) return null;
  return 'Use an https:// image URL, or upload a file.';
}

/** Two optional image slots (A and B) for the "try it" forms: each takes an https URL or a local file, which is sent
 *  to the API as a base64 data URL. Values are '' for an empty slot. */
export function ImageSlots({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [error, setError] = useState('');
  const files = useRef<(HTMLInputElement | null)[]>([]);
  const set = (index: number, next: string) => onChange(LABELS.map((_, i) => (i === index ? next : value[i] ?? '')));
  const pick = (index: number, file: File | undefined) => {
    if (!file) return;
    if (!TYPES.includes(file.type)) { setError('Use a PNG, JPEG, WebP or GIF image.'); return; }
    if (file.size > MAX_BYTES) { setError('Images must be 2 MB or smaller.'); return; }
    setError('');
    const reader = new FileReader();
    reader.onload = () => set(index, String(reader.result));
    reader.onerror = () => setError('That file couldn’t be read.');
    reader.readAsDataURL(file);
  };
  const urlProblem = value.map(imageSlotProblem).find(Boolean);
  return <div className="poll-field">
    <span className="poll-field-label">Images for an A/B test <em>optional</em></span>
    <div className="image-slots">
      {LABELS.map((label, index) => {
        const current = value[index] ?? '';
        const uploaded = current.startsWith('data:');
        const preview = uploaded || isHttpsUrl(current) ? current : '';
        return <div key={label} className="image-slot">
          <span className="image-slot-label">{label}</span>
          <div className="image-slot-preview">{preview ? <img src={preview} alt={`Image ${label}`} referrerPolicy="no-referrer" /> : <ImagePlus size={18} aria-hidden="true" />}</div>
          <input value={uploaded ? 'Uploaded image' : current} readOnly={uploaded} placeholder="https://… image URL" aria-label={`Image ${label} URL`}
            aria-invalid={!!imageSlotProblem(current)} onChange={event => set(index, event.target.value.trim())} data-testid={`input-image-${label}`} />
          <div className="image-slot-actions">
            <button type="button" onClick={() => files.current[index]?.click()}>Upload</button>
            {current && <button type="button" aria-label={`Remove image ${label}`} onClick={() => set(index, '')}><X size={12} /></button>}
          </div>
          <input ref={el => { files.current[index] = el; }} type="file" accept={TYPES.join(',')} hidden
            onChange={event => { pick(index, event.target.files?.[0]); event.target.value = ''; }} data-testid={`file-image-${label}`} />
        </div>;
      })}
    </div>
    {(error || urlProblem) && <p className="poll-error" role="alert">{error || urlProblem}</p>}
  </div>;
}
