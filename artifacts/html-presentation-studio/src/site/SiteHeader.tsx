import { Link } from 'wouter';
import { LogoMark } from './LogoMark';
import { MessageSquare } from 'lucide-react';
import { CONTACT_EMAIL, SupportLink } from './SupportLink';
import { TOOLS } from './tools';
import './site.css';

export function SiteHeader({ edition = 'A collection of tools for the agentic future' }: { edition?: string }) {
  return <header className="tools-home-header">
    <Link href="/" className="tools-home-brand site-brand-link" aria-label="agenticweb.tools home">
      <LogoMark size={31} className="site-logo-mark" />
      <span>agenticweb<span className="tools-home-domain">.tools</span></span>
      <span className="tools-home-brand-divider" aria-hidden="true" />
      <span className="tools-home-studio-label">TOOLS STUDIO</span>
    </Link>
    <span className="site-header-side">
      <span className="tools-home-edition">{edition}</span>
      {/* Feedback is an email: it opens the visitor's own mail app, so nothing is collected here. */}
      <a className="site-feedback" href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Feedback on agenticweb.tools')}`} data-testid="link-feedback-email"><MessageSquare size={13} aria-hidden="true" /> Feedback</a>
    </span>
  </header>;
}

export function SiteFooter() {
  return <footer className="site-footer">
    {/* Every tool page links to the others here, so people and crawlers can move between tools without going home first. */}
    <nav className="site-tools-nav" aria-label="All tools">
      <span>ALL TOOLS</span>
      {TOOLS.map(tool => <Link key={tool.path} href={tool.path}>{tool.name}</Link>)}
      <a href="/llms.txt">For agents: llms.txt</a>
    </nav>
    <div className="site-support">
      <p><b>Free forever.</b> No account, no paywall, no ads. Any questions? Write to us.</p>
      <SupportLink />
    </div>
    <div className="tools-home-footer">
      <span>TOOLS STUDIO <i>·</i> BUILT FOR WHAT’S NEXT</span>
      <span>Human-led. Agent-ready.</span>
    </div>
  </footer>;
}
