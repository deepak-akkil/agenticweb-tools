import { CODE_SCALE, MARGINS, PAGE_SIZES, TWIPS_PER_INCH, contentBox, normalizeOptions, type ExportOptions } from './markdownOptions';
import type { Block, Inline, MarkdownDocument } from './markdownModel';
import { buildToc, captionedImage, titleHeadingId, type TocEntry } from './markdownOutline';
import { mix, resolveLook, type Look, type ResolvedHeading } from './markdownStyles';

// The document model as one self-contained HTML page: the live preview, the page handed to the browser's print
// engine for "Save as PDF", and the downloadable .html file are the same markup and the same stylesheet. The
// stylesheet is generated from the chosen document style (markdownStyles.ts), the same definition the Word
// builder reads.
//
// Nothing from the Markdown reaches this file as markup. Every tag below is written here, every piece of text and
// every attribute value goes through escapeHtml, and link and image addresses were checked when the model was
// built. The page also carries a Content-Security-Policy that forbids scripts, so the file stays inert wherever
// it is opened. The styles use system fonts only: nothing is fetched.

/**
 * `preview`: links are shown but have no address, so a click can't navigate the preview frame to another site;
 *   the page is drawn as a sheet of paper when the frame is wide enough for one.
 * `print`: real addresses, which the print engine turns into clickable links in the PDF.
 * `file`: real addresses, for the downloaded .html, plus a dark variant for screens that ask for one.
 */
export type HtmlMode = 'preview' | 'print' | 'file';
export type HtmlOptions = {
  mode: HtmlMode;
  /** Off by default: a remote image is a request to someone else's server. When on, https images are loaded. */
  remoteImages: boolean;
};

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, character => ESCAPES[character]);

/**
 * `default-src 'none'` covers scripts, frames, fonts, media and connections; `base-uri` and `form-action` don't
 * fall back to it, so they are closed separately. Images are data: only unless the person turned remote images on.
 */
export const contentSecurityPolicy = (remoteImages: boolean) =>
  `default-src 'none'; img-src data:${remoteImages ? ' https:' : ''}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;

export const documentTitle = (doc: MarkdownDocument, options: Pick<ExportOptions, 'title'>) => options.title.trim() || doc.title || 'Document';

type RenderContext = { html: HtmlOptions; captions: boolean; titleId: string | null };

const loadsRemote = (src: string, html: HtmlOptions) => html.remoteImages && src.startsWith('https://');

function renderInlines(inlines: Inline[], html: HtmlOptions, inLink = false): string {
  return inlines.map(item => {
    if (item.type === 'break') return '<br>';
    if (item.type === 'text') {
      let out = escapeHtml(item.text);
      if (item.code) out = `<code>${out}</code>`;
      if (item.strike) out = `<del>${out}</del>`;
      if (item.italic) out = `<em>${out}</em>`;
      if (item.bold) out = `<strong>${out}</strong>`;
      return out;
    }
    if (item.type === 'image') {
      if (item.kind === 'embedded') return `<img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}">`;
      if (item.kind === 'missing') return `<span class="missing">[image: ${escapeHtml(item.alt || item.src || 'not shown')}]</span>`;
      if (loadsRemote(item.src, html)) return `<img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" referrerpolicy="no-referrer">`;
      // A remote image that isn't loaded is a link to it, labelled with its alt text.
      const label = escapeHtml(item.alt || item.src);
      return inLink ? label : anchor(item.src, label, html);
    }
    return anchor(item.href, renderInlines(item.children, html, true), html);
  }).join('');
}

function anchor(href: string, label: string, html: HtmlOptions): string {
  // The preview frame must not be navigable. In the print frame a `#heading` address resolves against the
  // frame's base address like the frame's own, so the print engine writes it as a jump inside the PDF.
  if (html.mode === 'preview') return `<a title="${escapeHtml(href)}">${label}</a>`;
  return `<a href="${escapeHtml(href)}"${href.startsWith('#') ? '' : ' rel="noopener noreferrer"'}>${label}</a>`;
}

/** The table of contents: a linked list, indented by level. */
export function renderToc(entries: TocEntry[], html: HtmlOptions): string {
  if (!entries.length) return '';
  const items = entries.map(entry => `<li class="toc-${entry.level}">${anchor(`#${entry.id}`, escapeHtml(entry.text), html)}</li>`).join('');
  return `<nav class="toc" aria-label="Contents"><p class="toc-title">Contents</p><ul>${items}</ul></nav>`;
}

function renderBlocks(blocks: Block[], context: RenderContext, listDepth: number, prefix = ''): string {
  const { html } = context;
  let lead = prefix;
  const out = blocks.map((block, index) => {
    // A task item's checkbox sits at the start of its first paragraph.
    const start = index === 0 && block.type === 'paragraph' ? lead : '';
    if (start) lead = '';
    switch (block.type) {
      case 'heading':
        return `<h${block.level} id="${escapeHtml(block.id)}"${block.id === context.titleId ? ' class="doc-title"' : ''}>${renderInlines(block.inlines, html)}</h${block.level}>`;
      case 'paragraph': {
        const figure = context.captions && !start ? captionedImage(block) : null;
        if (figure && (figure.kind === 'embedded' || loadsRemote(figure.src, html))) {
          return `<figure>${renderInlines(block.inlines, html)}<figcaption>${escapeHtml(figure.alt.trim())}</figcaption></figure>`;
        }
        return `<p>${start}${renderInlines(block.inlines, html)}</p>`;
      }
      case 'code': return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
      case 'quote': return `<blockquote>${renderBlocks(block.blocks, context, listDepth)}</blockquote>`;
      case 'rule': return '<hr>';
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul';
        const items = block.items.map(item => {
          if (item.checked === null) return `<li>${renderBlocks(item.blocks, context, listDepth + 1)}</li>`;
          const box = `<span class="box" role="img" aria-label="${item.checked ? 'Done' : 'To do'}">${item.checked ? '☑' : '☐'}</span>`;
          return `<li class="task${item.checked ? ' done' : ''}">${renderBlocks(item.blocks, context, listDepth + 1, box)}</li>`;
        }).join('');
        return `<${tag} class="d${listDepth % 3}${block.tight ? ' tight' : ''}"${block.ordered && block.start !== 1 ? ` start="${block.start}"` : ''}>${items}</${tag}>`;
      }
      case 'table': {
        const cell = (tag: 'th' | 'td', inlines: Inline[], column: number) => {
          const align = block.align[column];
          return `<${tag}${align === 'center' ? ' class="ac"' : align === 'right' ? ' class="ar"' : ''}${tag === 'th' ? ' scope="col"' : ''}>${renderInlines(inlines, html)}</${tag}>`;
        };
        const head = `<thead><tr>${block.header.map((inlines, column) => cell('th', inlines, column)).join('')}</tr></thead>`;
        const body = block.rows.length ? `<tbody>${block.rows.map(row => `<tr>${row.map((inlines, column) => cell('td', inlines, column)).join('')}</tr>`).join('')}</tbody>` : '';
        return `<div class="table-wrap"><table>${head}${body}</table></div>`;
      }
    }
  });
  return (lead ? `<p>${lead}</p>` : '') + out.join('\n');
}

/** The document's markup, without the page around it. The contents list, when asked for, follows the title. */
export function renderBody(doc: MarkdownDocument, html: HtmlOptions, rawOptions?: Partial<ExportOptions>): string {
  const options = normalizeOptions(rawOptions);
  const context: RenderContext = { html, captions: resolveLook(options).captions, titleId: resolveLook(options).title ? titleHeadingId(doc) : null };
  const toc = options.toc ? renderToc(buildToc(doc), html) : '';
  if (!toc) return renderBlocks(doc.blocks, context, 0);
  const lead = titleHeadingId(doc) ? 1 : 0;
  return [renderBlocks(doc.blocks.slice(0, lead), context, 0), toc, renderBlocks(doc.blocks.slice(lead), context, 0)].filter(Boolean).join('\n');
}

const inches = (twips: number) => `${+(twips / TWIPS_PER_INCH).toFixed(3)}in`;
const BACKSLASH = String.fromCharCode(92);
/** A CSS string literal. Anything that could end the string, or the <style> element around it, is written as a hex escape. */
export const cssString = (text: string) => `"${text.replace(/[\u{0}-\u{1f}\u{7f}"'<>&\x5c]/gu, character => `${BACKSLASH}${character.codePointAt(0)!.toString(16)} `)}"`;

function headingCss(selector: string, heading: ResolvedHeading, extra = ''): string {
  return `${selector}{margin:${heading.before}em 0 ${heading.after}em;font-size:${heading.size}em;font-weight:${heading.bold ? 700 : 400};font-style:${heading.italic ? 'italic' : 'normal'};color:#${heading.color};`
    + `text-transform:${heading.caps ? 'uppercase' : 'none'};letter-spacing:${heading.caps ? '.06em' : 'normal'};`
    + (heading.rule ? `padding-bottom:.25em;border-bottom:${heading.rule.width}pt solid #${heading.rule.color};` : 'padding-bottom:0;border-bottom:0;')
    + `${extra}}`;
}

/** The dark variant of the downloaded HTML file: the same style with the paper and ink swapped. Screens only. */
function darkCss(look: Look): string {
  const accent = mix(look.palette.accent, 'FFFFFF', 0.45);
  const ink = (color: string) => (color === look.palette.accentText || color === look.palette.accent ? accent : color === look.palette.muted ? 'A9B1BC' : 'F1F3F5');
  const headings = [...look.headings.map((heading, index) => `h${index + 1}{color:#${ink(heading.color)}}`), look.title ? `h1.doc-title{color:#${ink(look.title.color)}}` : ''].join('');
  return `@media screen and (prefers-color-scheme:dark){
:root{color-scheme:dark}
html{background:#15171A}
body{color:#DDE1E6}
${headings}
a{color:#${accent}}
code,pre{background:#22262B;border-color:#3A4048}
blockquote{color:#B9C0C9${look.quote.fill ? `;background:#${mix(look.palette.accent, '15171A', 0.86)}` : ''}}
th,td,table,hr,.toc,h1,h2,h3{border-color:#3A4048}
th{${look.table.headerFill === look.palette.accent ? '' : 'background:#22262B;color:#F1F3F5'}}
tbody tr:nth-child(even) td{background:${look.table.band ? '#1B1E22' : 'none'}}
.toc-title{color:#F1F3F5}
figcaption,.missing{color:#A9B1BC}
}`;
}

/** One stylesheet for screen and paper, generated from the document style. Sizes are in points, em and inches so the printed page matches the Word file. */
export function documentCss(rawOptions: Partial<ExportOptions>, mode: HtmlMode = 'file', title = ''): string {
  const options = normalizeOptions(rawOptions);
  const look = resolveLook(options);
  const box = contentBox(options);
  const page = PAGE_SIZES[options.pageSize];
  const margin = MARGINS[options.margins].twips;
  const { palette, table, quote, code } = look;
  const headings = look.headings.map((heading, index) => headingCss(`h${index + 1}`, heading)).join('\n');
  const cellLine = `1px solid #${table.line}`;
  // The preview draws the page as a sheet of paper at its real size once the frame is wide enough to hold one;
  // in a narrower frame (a phone, or beside the editor) the text simply fills the width.
  const sheetWidth = Math.round((page.width / TWIPS_PER_INCH) * 96);
  const sheet = mode === 'preview' ? `
@media screen and (min-width:${sheetWidth + 40}px){
html{background:#E4E1DC}
body{width:${inches(page.width)};max-width:none;min-height:${inches(page.height)};margin:20px auto;padding:${inches(margin)};box-shadow:0 1px 3px #0000002E,0 10px 28px #0000001F}
}` : '';
  const marginFont = `9pt ${look.font.css}`;
  const marginBoxes = (options.pageNumbers ? `@bottom-center{content:counter(page);font:${marginFont};color:#${palette.muted}}` : '')
    + (options.headerTitle && title ? `@top-right{content:${cssString(title)};font:${marginFont};color:#${palette.muted}}` : '');
  return `
:root{color-scheme:light}
*{box-sizing:border-box}
html{background:#fff}
body{margin:0 auto;padding:28px 22px 48px;max-width:calc(${inches(box.width)} + 44px);background:#fff;color:#${palette.text};font:${look.size}pt/${look.lineHeight} ${look.font.css};overflow-wrap:break-word;-webkit-text-size-adjust:100%;text-size-adjust:100%}
h1,h2,h3,h4,h5,h6{line-height:1.25;break-after:avoid;page-break-after:avoid;break-inside:avoid;page-break-inside:avoid}
${headings}
${look.title ? headingCss('h1.doc-title', look.title, `text-align:${look.title.align};`) : ''}
body>:first-child{margin-top:0}
p,ul,ol,blockquote,pre,figure,.table-wrap,.toc{margin:0 0 ${look.gap}em}
p{orphans:3;widows:3}
a{color:#${look.link};text-decoration:underline;overflow-wrap:anywhere}
code{padding:.1em .3em;border-radius:3px;background:#${look.inlineCode.fill};font:${CODE_SCALE}em ${look.mono.css}}
pre{padding:.7em .9em;border:${code.border ? `1px solid #${code.border}` : '0'};${code.bar ? `border-left:3pt solid #${code.bar};` : ''}border-radius:4px;background:#${code.fill};font:${CODE_SCALE}em/1.4 ${look.mono.css};white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4;orphans:3;widows:3}
pre code{padding:0;background:none;font:inherit}
blockquote{margin-left:0;margin-right:0;padding:${quote.fill ? '.6em .9em .6em 1em' : '.1em 0 .1em 1em'};border-left:${quote.barWidth}pt solid #${quote.bar};${quote.fill ? `border-radius:0 4px 4px 0;background:#${quote.fill};` : ''}color:#${quote.text};font-style:${quote.italic ? 'italic' : 'normal'}}
blockquote>:last-child,li>:last-child{margin-bottom:0}
ul,ol{padding-left:1.8em}
li{margin:.25em 0}
li>p{margin-bottom:.4em}
.tight>li>p{margin:0}
ul.d0{list-style-type:disc}ul.d1{list-style-type:circle}ul.d2{list-style-type:square}
ol.d0{list-style-type:decimal}ol.d1{list-style-type:lower-alpha}ol.d2{list-style-type:lower-roman}
.box{display:inline-block;width:1.5em}
.done>p:first-child>.box{color:#${look.checked}}
ul>li.task{list-style:none}
ul>li.task>p:first-child>.box{margin-left:-1.5em}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:${table.size}em;${table.lines === 'rows' ? `border-top:${cellLine};` : ''}}
thead{display:table-header-group}
tr{break-inside:avoid;page-break-inside:avoid}
th,td{padding:.4em .65em;text-align:left;vertical-align:top;${table.lines === 'grid' ? `border:${cellLine}` : `border-bottom:${cellLine}`}}
th{${table.headerFill ? `background:#${table.headerFill};` : ''}color:#${table.headerText};font-weight:700;${table.headerRule ? `border-bottom:${table.headerRule.width}pt solid #${table.headerRule.color}` : ''}}
${table.band ? `tbody tr:nth-child(even) td{background:#${table.band}}` : ''}
.ac{text-align:center}.ar{text-align:right}
hr{margin:1.4em ${+(look.rule.inset * 100).toFixed(1)}%;border:0;border-top:${look.rule.width}pt solid #${look.rule.color}}
img{max-width:100%;height:auto;break-inside:avoid;page-break-inside:avoid}
figure{text-align:center;break-inside:avoid;page-break-inside:avoid}
figure img{display:block;margin:0 auto}
figcaption{margin-top:.45em;color:#${palette.muted};font-size:.9em;font-style:italic}
.toc{padding:.7em 0 .8em;border-top:1px solid #${palette.lineSoft};border-bottom:1px solid #${palette.lineSoft};break-inside:avoid;page-break-inside:avoid}
.toc-title{margin:0 0 .4em;color:#${palette.heading};font-size:1.1em;font-weight:700}
.toc ul{margin:0;padding:0;list-style:none}
.toc li{margin:.2em 0}
.toc-1{padding-left:0}.toc-2{padding-left:1.4em}.toc-3{padding-left:2.8em}
.toc a{text-decoration:none}
.missing{color:#${palette.muted};font-style:italic}${sheet}
@page{size:${page.css};margin:${inches(margin)}${marginBoxes ? `;${marginBoxes}` : ''}}
@media print{
html,body{background:#fff}
body{width:auto;max-width:none;min-height:0;margin:0;padding:0;box-shadow:none}
.table-wrap{overflow:visible}
/* Keep every tint and filled table header when the print dialog's "Background graphics" is off. */
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}
/* A heading stays with the paragraph after it; a table row and a picture are never cut in two. */
h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid}
tr,img,figure{break-inside:avoid;page-break-inside:avoid}
li,blockquote{orphans:3;widows:3}
/* A code block may run over a page, but only between lines and never leaving one or two lines stranded. */
pre{break-inside:auto;orphans:3;widows:3}
}
${mode === 'file' ? darkCss(look) : ''}
`.trim();
}

/** A complete HTML page for the document. The same function feeds the preview frame, the print frame and the download. */
export function buildHtmlDocument(doc: MarkdownDocument, rawOptions: Partial<ExportOptions>, html: HtmlOptions): string {
  const options = normalizeOptions(rawOptions);
  const body = doc.blocks.length || html.mode !== 'preview'
    ? renderBody(doc, html, options)
    : '<p class="missing">Nothing to preview yet. Paste or type Markdown, or load the sample.</p>';
  const author = options.author.trim();
  const title = documentTitle(doc, options);
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(contentSecurityPolicy(html.remoteImages))}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${author ? `\n<meta name="author" content="${escapeHtml(author)}">` : ''}
<style>
${documentCss(options, html.mode, title)}
</style>
</head>
<body class="md-doc style-${options.style}">
${body}
</body>
</html>
`;
}
