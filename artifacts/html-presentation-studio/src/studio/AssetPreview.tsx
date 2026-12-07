import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { StudioFile } from './preview';

export const kindOf = (path: string) =>
  /\.(png|jpe?g|svg|webp|gif|avif)$/i.test(path) ? 'image' : /\.(mp4|webm|ogv|mov)$/i.test(path) ? 'video'
  : /\.(mp3|wav|m4a|oga|aac|flac)$/i.test(path) ? 'audio' : /\.pdf$/i.test(path) ? 'pdf'
  : /\.(txt|md|css|js|ts|json|csv|xml|html?)$/i.test(path) ? 'text' : 'other';
export const sizeLabel = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

export function useBlobUrl(blob: Blob | undefined, type?: string) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!blob) { setUrl(''); return; }
    const u = URL.createObjectURL(type ? new Blob([blob], { type }) : blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob, type]);
  return url;
}

const MAX_TEXT = 100_000;

export function AssetPreviewModal({ file, onClose }: { file: StudioFile; onClose: () => void }) {
  const kind = kindOf(file.path);
  const url = useBlobUrl(file.blob, kind === 'pdf' ? 'application/pdf' : undefined);
  const [text, setText] = useState('');
  const [textReady, setTextReady] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kind !== 'text') return;
    let off = false;
    setTextReady(false);setError('');
    file.blob.slice(0, MAX_TEXT).text().then(t => {
      if (!off){setText(t + (file.blob.size > MAX_TEXT ? '\n… truncated' : ''));setTextReady(true);}
    }).catch(()=>{if(!off){setError('This file could not be read.');setTextReady(true);}});
    return () => { off = true; };
  }, [file, kind]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const k = (e: KeyboardEvent) => {
      if(e.key === 'Escape'){e.preventDefault();e.stopPropagation();onClose();}
      if(e.key === 'Tab'){
        const nodes=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button,a[href],video[controls],audio[controls],iframe')||[]);
        const first=nodes[0],last=nodes[nodes.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
      }
    };
    window.addEventListener('keydown', k);
    return () => {window.removeEventListener('keydown', k);opener?.focus();};
  }, [onClose]);
  return <div className="asset-modal" role="dialog" aria-modal="true" aria-label={`Preview ${file.path}`} onClick={onClose} data-testid="modal-asset-preview">
    <div ref={dialog} className="asset-modal-card" onClick={e => e.stopPropagation()}>
      <div className="asset-modal-head"><span>{file.path}</span><button onClick={onClose} aria-label="Close preview" data-testid="button-close-preview"><X size={15} /></button></div>
      <div className="asset-modal-body">
        {kind === 'image' && url && <img src={url} alt={file.path} />}
        {kind === 'video' && url && <video src={url} controls preload="metadata" />}
        {kind === 'audio' && url && <audio src={url} controls preload="metadata" />}
        {kind === 'pdf' && url && <><iframe title={file.path} src={url} sandbox="" /><a href={url} target="_blank" rel="noopener noreferrer">Open PDF in a new tab</a></>}
        {kind === 'text' && <pre>{error || (textReady ? text || '(Empty file)' : 'Loading…')}</pre>}
        {kind === 'other' && <p>No preview available for this file type ({sizeLabel(file.blob.size)}).</p>}
      </div>
    </div>
  </div>;
}
