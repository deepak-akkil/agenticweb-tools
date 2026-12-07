import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { usePresentationStudio } from './usePresentationStudio';

type Props = { studio: ReturnType<typeof usePresentationStudio>; requestDelete: () => void };

export function CanvasContextMenu({ studio, requestDelete }: Props) {
  const menu = studio.contextMenu;
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const close = studio.closeContextMenu;
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    setPosition({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8)),
    });
    ref.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', close);
    };
  }, [menu, close]);
  if (!menu) return null;
  const run = (action: () => void) => { close(); action(); };
  const canMutate = menu.hasSelection && !menu.isSlide;
  return <div ref={ref} role="menu" aria-label="Slide actions" className="canvas-context-menu"
    data-testid="canvas-context-menu" style={{ left: position.x, top: position.y }}
    onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
    <div className="context-menu-heading">SLIDE ACTIONS</div>
    <button role="menuitem" onClick={() => run(() => studio.selectFromContext('selectSlide'))} data-testid="context-select-slide">Select slide</button>
    <button role="menuitem" disabled={!menu.canParent} onClick={() => run(() => studio.selectFromContext('selectParent'))} data-testid="context-select-parent">Select parent container</button>
    <div className="context-menu-rule" />
    <div className="context-menu-heading">OBJECT ORDER</div>
    {([
      ['front', 'Bring to front'], ['forward', 'Bring forward'],
      ['backward', 'Send backward'], ['back', 'Send to back'],
    ] as const).map(([order, label]) => <button key={order} role="menuitem" disabled={!canMutate}
      onClick={() => run(() => studio.arrangeSelection(order))} data-testid={`context-stack-${order}`}>{label}</button>)}
    {menu.orderTargets.map(target => {
      const before = target.kind === 'row' ? 'up' : target.kind === 'column' ? 'left' : 'earlier';
      const after = target.kind === 'row' ? 'down' : target.kind === 'column' ? 'right' : 'later';
      return <div key={`${target.kind}-${target.path.join('.')}`}>
        <div className="context-menu-rule" />
        <div className="context-menu-heading">{target.label.toUpperCase()} ORDER</div>
        <button role="menuitem" disabled={!target.before} title={target.reason}
          onClick={() => studio.reorderFromContext(target,-1)} data-testid={`context-move-${target.kind}-before`}>Move {target.label.toLowerCase()} {before}</button>
        <button role="menuitem" disabled={!target.after} title={target.reason}
          onClick={() => studio.reorderFromContext(target,1)} data-testid={`context-move-${target.kind}-after`}>Move {target.label.toLowerCase()} {after}</button>
        {target.reason && <p className="context-menu-hint">{target.reason}</p>}
      </div>;
    })}
    <div className="context-menu-rule" />
    <button role="menuitem" disabled={!studio.canCut} onClick={() => run(studio.cutSelected)} data-testid="context-cut">Cut {menu.groupCount > 1 ? 'selection' : 'element'}</button>
    <button role="menuitem" disabled={!studio.canCopy} onClick={() => run(studio.copySelected)} data-testid="context-copy">Copy {menu.groupCount > 1 ? 'selection' : 'element'}</button>
    <button role="menuitem" disabled={!studio.canPaste} onClick={() => run(studio.pasteObjects)} data-testid="context-paste">Paste</button>
    <div className="context-menu-rule" />
    <button role="menuitem" disabled={!canMutate} onClick={() => run(studio.duplicateSelected)} data-testid="context-duplicate">Duplicate {menu.groupCount > 1 ? 'selection' : 'element'}</button>
    <button role="menuitem" className="context-menu-danger" disabled={!canMutate} onClick={() => run(requestDelete)} data-testid="context-delete">Delete {menu.groupCount > 1 ? 'selection' : 'element'}…</button>
    <div className="context-menu-rule" />
    <button role="menuitem" onClick={() => run(studio.clearSelection)} data-testid="context-clear-selection">Clear selection</button>
  </div>;
}