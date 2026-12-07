export const NON_TEXT_TAGS = [
  'img', 'video', 'audio', 'svg', 'path', 'hr', 'canvas', 'br',
  'script', 'style', 'link', 'meta', 'input', 'textarea', 'select',
  'option', 'iframe', 'embed', 'object',
];

// Replacing a container's textContent would destroy its child elements.
export function canEditText(element: Element | null): boolean {
  return !!element && element.childElementCount === 0
    && !NON_TEXT_TAGS.includes(element.tagName.toLowerCase());
}

export type DirectTextSegment = { index: number; text: string };

// Child-node indexes, not element indexes: touching a text node leaves spans,
// links, line breaks, and their styles/attributes intact.
export function directTextSegments(element: Element | null): DirectTextSegment[] {
  if (!element || NON_TEXT_TAGS.includes(element.tagName.toLowerCase())) return [];
  return Array.from(element.childNodes).flatMap((node, index) =>
    node.nodeType === 3 && node.textContent?.trim()
      ? [{ index, text: node.textContent.trim() }] : []);
}

export function replaceTextSegment(element: Element | null, index: number, text: string): boolean {
  if (!element || NON_TEXT_TAGS.includes(element.tagName.toLowerCase()) || !Number.isInteger(index) || index < 0) return false;
  const node = element.childNodes[index];
  if (!node || node.nodeType !== 3) return false;
  const original = node.textContent || '';
  const leading = original.trim() ? original.match(/^\s*/)?.[0] || '' : index === 0 ? '' : original;
  const trailing = original.trim() ? original.match(/\s*$/)?.[0] || '' : index === 0 ? original : '';
  // Keep a text-node boundary even when cleared, so later sibling paths remain stable.
  node.textContent = (leading + text.trim() + trailing) || ' ';
  return true;
}

export const TEXT_SEGMENT_RUNTIME = `
    function directTextSegments(element){
      if(!element||NON_TEXT_TAGS.includes(element.tagName.toLowerCase()))return [];
      return Array.from(element.childNodes).flatMap((node,index)=>node.nodeType===3&&node.textContent.trim()?[{index,text:node.textContent.trim()}]:[]);
    }
    function replaceTextSegment(element,index,text){
      if(!element||NON_TEXT_TAGS.includes(element.tagName.toLowerCase())||!Number.isInteger(index)||index<0)return false;
      const node=element.childNodes[index];if(!node||node.nodeType!==3)return false;
      const original=node.textContent||'',leading=original.trim()?(original.match(/^\\s*/)?.[0]||''):(index===0?'':original),trailing=original.trim()?(original.match(/\\s*$/)?.[0]||''):(index===0?original:'');
      node.textContent=(leading+text.trim()+trailing)||' ';return true;
    }
`;