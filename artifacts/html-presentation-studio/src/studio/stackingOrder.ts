export type StackOrder = 'front' | 'back' | 'forward' | 'backward';

/** Runs in the preview: only the rendered document knows stylesheet stacking. */
export function applyStackOrder(elements: HTMLElement[], root: HTMLElement, order: StackOrder) {
  const view = root.ownerDocument.defaultView!;
  const css = (el: Element) => view.getComputedStyle(el);
  const locked = (el: Element) => !!el.closest('[data-studio-locked="true"]');
  const overlay = (el: Element) => el.matches('[data-studio-bridge],[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline],[data-studio-design-guides]');
  const context = (el: Element) => {
    const c = css(el), parent = el.parentElement && css(el.parentElement);
    return c.position === 'fixed' || c.position === 'sticky'
      || (c.zIndex !== 'auto' && (c.position !== 'static' || /flex|grid/.test(parent?.display || '')))
      || Number(c.opacity) < 1 || c.isolation === 'isolate'
      || (!!c.mixBlendMode && c.mixBlendMode !== 'normal')
      || (!!c.containerType && c.containerType !== 'normal')
      || ['transform', 'filter', 'perspective', 'backdropFilter', 'translate', 'rotate', 'scale', 'clipPath', 'maskImage']
        .some(key => { const value = c[key as keyof CSSStyleDeclaration]; return !!value && value !== 'none'; })
      || /paint|layout|strict|content/.test(c.contain || '')
      || /transform|opacity|filter|translate|rotate|scale/.test(c.willChange || '');
  };
  const selected = [...new Set(elements)].filter(el => el !== root && root.contains(el));
  if (!selected.length || selected.some(locked)) return [];
  const buckets = new Map<HTMLElement, Set<HTMLElement>>();
  for (const el of selected) {
    let node = el;
    while (node !== root) {
      let scope = node.parentElement;
      while (scope && scope !== root && !context(scope)) scope = scope.parentElement;
      if (!scope) break;
      if (locked(node)) return [];
      if (!buckets.has(scope)) buckets.set(scope, new Set());
      buckets.get(scope)!.add(node);
      node = scope;
    }
  }
  const changes: { element: HTMLElement; styles: Record<string, string> }[] = [];
  // Keep negative back layers above the slide's own background.
  if (!context(root)) {
    root.style.setProperty('isolation', 'isolate', 'important');
    changes.push({ element: root, styles: { isolation: 'isolate !important' } });
  }
  for (const [scope, members] of buckets) {
    const peers: HTMLElement[] = [];
    const visit = (parent: Element) => {
      for (const child of Array.from(parent.children) as HTMLElement[]) {
        if (overlay(child) || /^(SCRIPT|STYLE|LINK|META)$/.test(child.tagName) || css(child).display === 'none') continue;
        if (!members.has(child)) peers.push(child);
        if (!context(child) && !members.has(child)) visit(child);
      }
    };
    visit(scope);
    const level = (el: Element) => Number.parseInt(css(el).zIndex, 10) || 0;
    const items = [...members].sort((a, b) => level(a) - level(b) || (a.compareDocumentPosition(b) & 4 ? -1 : 1));
    const levels = peers.map(level);
    const low = Math.min(...items.map(level)), high = Math.max(...items.map(level));
    let start: number;
    if (order === 'front') start = Math.max(0, high, ...levels) + 1;
    else if (order === 'back') start = Math.min(0, low, ...levels) - items.length;
    else if (order === 'forward') {
      const next = levels.filter(value => value >= high);
      if (!next.length) continue;
      start = Math.min(...next) + 1;
    } else {
      const previous = levels.filter(value => value <= low);
      if (!previous.length) continue;
      start = Math.max(...previous) - items.length;
    }
    items.forEach((el, i) => {
      const styles: Record<string, string> = { 'z-index': `${start + i} !important` };
      // Never override stylesheet absolute/fixed positioning.
      if (css(el).position === 'static') styles.position = 'relative !important';
      for (const [key, value] of Object.entries(styles)) el.style.setProperty(key, value.replace(/ !important$/, ''), 'important');
      changes.push({ element: el, styles });
    });
  }
  return changes;
}