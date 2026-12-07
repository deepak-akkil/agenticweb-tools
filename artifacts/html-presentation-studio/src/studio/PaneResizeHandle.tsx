import type { usePaneResize } from './usePaneResize';
import { PANE_LIMITS } from './usePaneResize';

export function PaneResizeHandle({ side, panes }: { side: 'left' | 'right'; panes: ReturnType<typeof usePaneResize> }) {
  return <div className={`pane-resize-handle pane-resize-${side}`} role="separator" tabIndex={0}
    aria-label={`Resize ${side === 'left' ? 'slides and media' : 'inspector'} pane`}
    aria-orientation="vertical" aria-valuemin={PANE_LIMITS[side].min}
    aria-valuemax={PANE_LIMITS[side].max} aria-valuenow={panes.widths[side]}
    aria-controls={side === 'left' ? 'project-sidebar' : undefined}
    title="Drag to resize · Arrow keys to adjust · Double-click to reset"
    data-testid={`resize-${side}-pane`} {...panes.handle(side)}><span /></div>;
}