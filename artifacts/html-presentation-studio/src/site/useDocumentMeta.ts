import { useEffect } from 'react';

export const SITE_ORIGIN = 'https://agenticweb.tools';

export type DocumentMeta = {
  /** Full document title, e.g. 'PDF Tool · AgenticWeb.Tools'. */
  title: string;
  /** Meta description (also used for og:description). Aim for 120–160 characters. */
  description: string;
  /** Path on agenticweb.tools, e.g. '/pdf'; becomes the canonical URL and og:url. */
  canonicalPath: string;
  /** Optional robots directive, e.g. 'noindex, nofollow'. Leave out to keep the site default. */
  robots?: string;
  /** Optional share image (absolute URL or site path such as '/og-pdf.png') for og:image and twitter:image. */
  image?: string;
  /** Alt text for the share image. Defaults to the title, so the previous page's alt never describes this image. */
  imageAlt?: string;
  /** og:title / twitter:title, written for someone seeing the link in a chat. Defaults to the title. */
  shareTitle?: string;
  /** og:description / twitter:description. Defaults to the description. */
  shareDescription?: string;
};

// Usage: useDocumentMeta({ title, description, canonicalPath: '/pdf', robots?, image?, imageAlt?, shareTitle?, shareDescription? }) — pass null to leave the page's tags alone.
// Sets title, description, canonical, og:/twitter: title, description, url, image and image alt, and robots; restores previous values on unmount.
// Keep the strings in step with the route's static head in seo/<route>.html, which link-preview bots read without JavaScript.
export function useDocumentMeta(meta: DocumentMeta | null) {
  const { title, description, canonicalPath, robots, image, imageAlt, shareTitle, shareDescription } = meta ?? {};
  const active = meta !== null;

  useEffect(() => {
    if (!active) return;
    const absolute = (path: string) => (/^https?:\/\//.test(path) ? path : SITE_ORIGIN + (path.startsWith('/') ? path : `/${path}`));
    const url = absolute(canonicalPath!);
    const previousTitle = document.title;
    document.title = title!;
    // The site's own share images are 1200 × 630 PNGs; anything else (a poll's or profile's own image) is not, so
    // the type and size hints must not carry over to it.
    const ownImage = !!image && !/^https?:\/\//.test(image);
    const restores = [
      setHeadTag('meta', 'name', 'description', 'content', description!),
      setHeadTag('link', 'rel', 'canonical', 'href', url),
      setHeadTag('meta', 'property', 'og:title', 'content', shareTitle ?? title!),
      setHeadTag('meta', 'property', 'og:description', 'content', shareDescription ?? description!),
      setHeadTag('meta', 'property', 'og:url', 'content', url),
      setHeadTag('meta', 'name', 'twitter:title', 'content', shareTitle ?? title!),
      setHeadTag('meta', 'name', 'twitter:description', 'content', shareDescription ?? description!),
      ...(image ? [
        setHeadTag('meta', 'property', 'og:image', 'content', absolute(image)),
        setHeadTag('meta', 'name', 'twitter:image', 'content', absolute(image)),
        setHeadTag('meta', 'property', 'og:image:alt', 'content', imageAlt ?? title!),
        setHeadTag('meta', 'name', 'twitter:image:alt', 'content', imageAlt ?? title!),
        setHeadTag('meta', 'property', 'og:image:type', 'content', ownImage ? 'image/png' : null),
        setHeadTag('meta', 'property', 'og:image:width', 'content', ownImage ? '1200' : null),
        setHeadTag('meta', 'property', 'og:image:height', 'content', ownImage ? '630' : null),
      ] : []),
      ...(robots ? [setHeadTag('meta', 'name', 'robots', 'content', robots)] : []),
    ];
    return () => {
      document.title = previousTitle;
      restores.reverse().forEach(restore => restore());
    };
  }, [active, title, description, canonicalPath, robots, image, imageAlt, shareTitle, shareDescription]);
}

// Sets one attribute on a <meta>/<link> in <head> (creating the tag if needed), or removes the tag when value is null;
// returns a function that undoes it.
function setHeadTag(tagName: 'meta' | 'link', keyAttr: string, key: string, valueAttr: string, value: string | null) {
  let tag = document.head.querySelector<HTMLElement>(`${tagName}[${keyAttr}="${key}"]`);
  if (value === null) {
    if (!tag) return () => {};
    const removed = tag;
    const next = removed.nextSibling;
    removed.remove();
    return () => { document.head.insertBefore(removed, next?.parentNode === document.head ? next : null); };
  }
  const created = !tag;
  const previous = tag?.getAttribute(valueAttr) ?? null;
  if (!tag) {
    tag = document.createElement(tagName);
    tag.setAttribute(keyAttr, key);
    document.head.appendChild(tag);
  }
  tag.setAttribute(valueAttr, value);
  return () => {
    if (created) tag!.remove();
    else if (previous === null) tag!.removeAttribute(valueAttr);
    else tag!.setAttribute(valueAttr, previous);
  };
}
