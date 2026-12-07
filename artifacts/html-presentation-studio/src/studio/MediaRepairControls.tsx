import { useMemo, useState, type ChangeEvent } from 'react';
import type { StudioFiles } from './preview';
import { collectMissingImages, type MissingImageReference } from './mediaRepair';
import './mediaRepair.css';

export type MediaRepairControlsProps = {
  files: StudioFiles;
  onRenameAsset: (oldPath: string, newPath: string) => Promise<void> | void;
  onRepairReference: (missingPath: string, newPath: string) => Promise<void> | void;
  onUploadMissing: (missingPath: string, file: File) => Promise<void> | void;
};

const imageExtensions = /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;
const pathKey = (path: string) => path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

export function MediaRepairControls({ files, onRenameAsset, onRepairReference, onUploadMissing }: MediaRepairControlsProps) {
  const missingImages = useMemo(() => collectMissingImages(files), [files]);
  const uploadedImages = useMemo(() => Object.entries(files)
    .filter(([path, file]) => imageExtensions.test(path) || file.blob.type.toLowerCase().startsWith('image/'))
    .map(([path]) => path)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [files]);
  const [repairPaths, setRepairPaths] = useState<Record<string, string>>({});
  const [selectedImages, setSelectedImages] = useState<Record<string, string>>({});
  const [renameSource, setRenameSource] = useState('');
  const [renameTarget, setRenameTarget] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  const perform = async (action: () => Promise<void> | void, success: string) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await action();
      setFeedback(success);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The image repair could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const repairPath = (image: MissingImageReference) => repairPaths[image.expectedPath] ?? '';
  const upload = (image: MissingImageReference, event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    void perform(() => onUploadMissing(image.expectedPath, file), `Uploaded image for ${image.expectedPath}.`);
  };

  return <section className="media-repair" aria-label="Repair missing images" data-testid="media-repair-controls">
    <header className="media-repair-heading">
      <div>
        <span className="media-repair-kicker">PROJECT ASSETS</span>
        <h2>Missing image files</h2>
      </div>
      <span className="media-repair-count" aria-label={`${missingImages.length} missing image paths`}>{missingImages.length}</span>
    </header>
    <p className="media-repair-intro">Reconnect local image references or upload a file directly to its expected project path. Remote images are left untouched.</p>

    {error && <p className="media-repair-message media-repair-error" role="alert" data-testid="media-repair-error">{error}</p>}
    {feedback && <p className="media-repair-message media-repair-success" role="status" data-testid="media-repair-feedback">{feedback}</p>}

    {missingImages.length ? <div className="media-repair-list" data-testid="media-repair-missing-list">
      {missingImages.map(image => {
        const key = pathKey(image.expectedPath);
        return <article className="media-repair-item" key={image.expectedPath} data-testid={`media-repair-item-${key}`}>
          <div className="media-repair-item-heading">
            <div className="media-repair-expected">
              <strong>{image.expectedPath}</strong>
              <span>{image.occurrenceCount} {image.occurrenceCount === 1 ? 'reference' : 'references'}</span>
            </div>
            <ul className="media-repair-sources" aria-label="Referenced from">
              {image.sources.map(source => <li key={`${source.path}:${source.slide ?? ''}`}>
                {source.path}{source.slide ? ` · slide ${source.slide}` : ''}
              </li>)}
            </ul>
          </div>
          <label className="field media-repair-field">
            <span className="field-label">Correct to an existing project path</span>
            <input className="field-input" value={repairPath(image)}
              onChange={event => setRepairPaths(previous => ({ ...previous, [image.expectedPath]: event.target.value }))}
              aria-label={`Corrected path for ${image.expectedPath}`} data-testid={`input-repair-path-${key}`} />
          </label>
          <div className="media-repair-actions">
            <button type="button" className="tool-button" disabled={busy || !repairPath(image).trim()}
              onClick={() => void perform(() => onRepairReference(image.expectedPath, repairPath(image)), `References to ${image.expectedPath} repaired.`)}
              data-testid={`button-repair-path-${key}`}>Use path</button>
            <label className="field media-repair-select-field">
              <span className="field-label">Or choose an uploaded image</span>
              <select className="field-select" value={selectedImages[image.expectedPath] ?? ''}
                onChange={event => setSelectedImages(previous => ({ ...previous, [image.expectedPath]: event.target.value }))}
                aria-label={`Uploaded image for ${image.expectedPath}`} data-testid={`select-repair-image-${key}`}>
                <option value="">Choose project image</option>
                {uploadedImages.map(path => <option value={path} key={path}>{path}</option>)}
              </select>
            </label>
            <button type="button" className="tool-button" disabled={busy || !selectedImages[image.expectedPath]}
              onClick={() => {
                const target = selectedImages[image.expectedPath];
                if (target) void perform(() => onRepairReference(image.expectedPath, target), `References to ${image.expectedPath} repaired.`);
              }} data-testid={`button-repair-existing-${key}`}>Use image</button>
            <label className="media-repair-upload">
              <input type="file" accept="image/*" disabled={busy} aria-label={`Upload image for ${image.expectedPath}`}
                onChange={event => upload(image, event)} data-testid={`input-upload-missing-${key}`} />
              <span className="tool-button">Upload to expected path</span>
            </label>
          </div>
        </article>;
      })}
    </div> : <div className="media-repair-empty" role="status" data-testid="media-repair-empty">
      <strong>All local image references are connected.</strong>
      <span>No missing project images were found.</span>
    </div>}

    <section className="media-repair-rename" aria-labelledby="media-repair-rename-title" data-testid="media-repair-rename-section">
      <div>
        <span className="media-repair-kicker">KEEP REFERENCES IN SYNC</span>
        <h3 id="media-repair-rename-title">Rename an uploaded image</h3>
        <p>Use a full project-relative path. References to the current filename will be updated in HTML and CSS.</p>
      </div>
      <div className="media-repair-rename-fields">
        <label className="field">
          <span className="field-label">Uploaded image</span>
          <select className="field-select" value={renameSource} onChange={event => {
            setRenameSource(event.target.value);
            setRenameTarget(event.target.value);
          }} aria-label="Uploaded image to rename" data-testid="select-rename-image">
            <option value="">Choose project image</option>
            {uploadedImages.map(path => <option value={path} key={path}>{path}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">New project-relative path</span>
          <input className="field-input" value={renameTarget} onChange={event => setRenameTarget(event.target.value)}
            aria-label="New project-relative image path" data-testid="input-rename-image-path" />
        </label>
        <button type="button" className="tool-button media-repair-rename-button"
          disabled={busy || !renameSource || !renameTarget.trim()}
          onClick={() => void perform(async () => {
            await onRenameAsset(renameSource, renameTarget);
            setRenameSource(renameTarget.trim());
            setRenameTarget(renameTarget.trim());
          }, `Renamed ${renameSource} to ${renameTarget}.`)}
          data-testid="button-rename-image">Rename image</button>
      </div>
      {!uploadedImages.length && <p className="field-hint">Upload an image to Project Files before renaming it.</p>}
    </section>
  </section>;
}