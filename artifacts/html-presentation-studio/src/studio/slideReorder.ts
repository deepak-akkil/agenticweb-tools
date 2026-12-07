export type SlideDropPlacement = 'before' | 'after';

export function canReorderSlides(source: string, target: string) {
  const embeddedSource = source.match(/^(.*)::\d+$/), embeddedTarget = target.match(/^(.*)::\d+$/);
  return !embeddedSource && !embeddedTarget
    || !!embeddedSource && !!embeddedTarget && embeddedSource[1] === embeddedTarget[1];
}

/** Keep slides in their owning deck, just like the existing up/down controls. */
export function moveSlideInOrder(order: string[], source: string, target: string, placement: SlideDropPlacement) {
  if (source === target || !order.includes(source) || !order.includes(target) || !canReorderSlides(source, target)) return order;
  const next = order.filter(page => page !== source);
  next.splice(next.indexOf(target) + (placement === 'after' ? 1 : 0), 0, source);
  return next.every((page, index) => page === order[index]) ? order : next;
}