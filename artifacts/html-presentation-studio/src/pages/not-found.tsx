import { Link, useLocation } from 'wouter';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';

export default function NotFound() {
  const [location] = useLocation();
  useDocumentMeta({
    title: 'Page not found · AgenticWeb.Tools',
    description: 'This page isn’t here. The link may be mistyped, or the page may have moved.',
    canonicalPath: location,
    robots: 'noindex, nofollow',
  });
  return <main className="tools-home" aria-labelledby="not-found-title">
    <SiteHeader />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> 404</span>
      <h1 id="not-found-title" className="site-title">This page <em>isn’t here.</em></h1>
      <p className="site-lede">The link may be mistyped, or the page may have moved.</p>
      <Link href="/" className="site-button">Back to Tools Studio</Link>
      <SiteFooter />
    </section>
  </main>;
}
