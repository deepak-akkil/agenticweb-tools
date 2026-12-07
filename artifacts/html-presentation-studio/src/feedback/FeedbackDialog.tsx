import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog. Focus moves into it when it opens (to the element marked data-autofocus, else the first control),
 * Tab and Shift+Tab stay inside it, Escape or a click on the backdrop closes it, and focus goes back to whatever
 * opened it when it closes. `returnFocus` names that element when the dialog opens some time after the click (after
 * an export has run, say) and focus may have wandered in between.
 */
export function FeedbackDialog({ title, onClose, children, wide, alert, returnFocus }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; alert?: boolean; returnFocus?: HTMLElement | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element => element.offsetParent !== null);
    (dialog.querySelector<HTMLElement>('[data-autofocus]') ?? controls()[0] ?? dialog).focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.current(); return; }
      if (event.key !== 'Tab') return;
      const items = controls();
      if (!items.length) { event.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      const inside = dialog.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (!inside || document.activeElement === last)) { event.preventDefault(); first.focus(); }
    };
    // Capture phase, so the tool's own shortcuts never see keys meant for the dialog.
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return <div className="modal-overlay fb-overlay-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={ref} className={`dialog fb-dialog ${wide ? 'is-wide' : ''}`} role={alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="fb-icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </div>
      {children}
    </div>
  </div>;
}
