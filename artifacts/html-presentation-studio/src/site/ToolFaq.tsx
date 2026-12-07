import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import FAQS from './faqs.json';
import './faq.css';

// The FAQ at the bottom of every tool page. Its questions are the ones in that page's FAQPage structured data
// (seo/<route>.html), so what people can open is what search engines were told is on the page; faqs.json is kept in
// step by tests/tool-faq.test.cjs. A page adds its own short notes after them as further items.

export type FaqRoute = keyof typeof FAQS;

/** One collapsible question: the title is always shown, the answer opens in place. */
export function FaqItem({ q, children }: { q: ReactNode; children: ReactNode }) {
  return <details className="tool-faq-item">
    <summary><h3>{q}</h3><ChevronDown size={15} className="tool-faq-chevron" aria-hidden="true" /></summary>
    <div className="tool-faq-answer">{children}</div>
  </details>;
}

/** `inert` takes the section out of reach while a page shows something on top of it (Markdown's full-screen viewer). */
export function ToolFaq({ route, inert, children }: { route: FaqRoute; inert?: boolean; children?: ReactNode }) {
  return <section className="tool-faq" aria-labelledby="tool-faq-title" inert={inert} data-testid="tool-faq">
    <h2 id="tool-faq-title">FAQ</h2>
    <div className="tool-faq-list">
      {FAQS[route].map(item => <FaqItem key={item.q} q={item.q}><p>{item.a}</p></FaqItem>)}
      {children}
    </div>
  </section>;
}
