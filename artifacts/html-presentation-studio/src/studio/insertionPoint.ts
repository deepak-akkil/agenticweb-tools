/**
 * Slide footers are page chrome: template items and semantic <footer> / contentinfo regions.
 * New content (tables, pasted objects) must never be nested inside them, or it inherits the
 * footer's flex row and width limits instead of sitting in the slide.
 */
const TEMPLATE_OWNED = 'data-studio-template-owned';

export type InsertionPoint = {parent:Element;before:Node|null};

function isFooterRegion(element:Element) {
  return element.hasAttribute(TEMPLATE_OWNED)||element.tagName.toLowerCase()==='footer'||element.getAttribute('role')==='contentinfo';
}

/** The outermost footer region that contains `node` (or is `node`), without leaving `root`. */
export function footerRegion(root:Element,node:Element|null):Element|null {
  if(!node||node===root||!root.contains(node))return null;
  let found:Element|null=null;
  for(let current:Element|null=node;current&&current!==root;current=current.parentElement){
    if(isFooterRegion(current))found=current;
  }
  return found;
}

/**
 * Where a new object goes when `anchor` is selected: right after the anchor, except that an anchor
 * inside a footer region puts the object beside the footer (before a semantic footer, at the end
 * of the slide for template items) rather than inside it.
 */
export function insertionPointAfter(root:Element,anchor:Element|null):InsertionPoint {
  if(!anchor||anchor===root||!root.contains(anchor)||!anchor.parentElement)return {parent:root,before:null};
  const region=footerRegion(root,anchor);
  if(!region)return {parent:anchor.parentElement,before:anchor.nextSibling};
  if(region.hasAttribute(TEMPLATE_OWNED)||!region.parentElement)return {parent:root,before:null};
  return {parent:region.parentElement,before:region};
}

/** Paste target for a selection: the selection itself, or the container beside its footer region. */
export function placementOutsideFooter(root:Element,anchor:Element):{anchor:Element;before:Element|null} {
  const region=footerRegion(root,anchor);
  if(!region)return {anchor,before:null};
  if(region.hasAttribute(TEMPLATE_OWNED)||!region.parentElement)return {anchor:root,before:null};
  return {anchor:region.parentElement,before:region};
}
