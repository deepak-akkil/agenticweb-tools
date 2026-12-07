import { Mail } from 'lucide-react';
import './site.css';

export const CONTACT_EMAIL = 'hello@agenticweb.tools';

/** "Free forever" + where to write with any question. `dark` sits in the editors' top bars, `light` on the cream site pages. */
export function SupportLink({ variant = 'light' }: { variant?: 'light' | 'dark' }) {
  return <a className={`support-link support-${variant}`} href={`mailto:${CONTACT_EMAIL}`} title={`These tools are free forever. Questions or feedback: ${CONTACT_EMAIL}`} data-testid="link-contact">
    <Mail size={13} aria-hidden="true" />
    <span className="support-free">Free forever</span>
    <span className="support-dot" aria-hidden="true">·</span>
    <span className="support-cta">{CONTACT_EMAIL}</span>
  </a>;
}
