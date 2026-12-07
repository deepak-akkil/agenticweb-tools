import { Activity, BadgeCheck, ClipboardList, Dices, FileDown, FileText, Gavel, Hourglass, MessageCircleQuestion, MessageSquarePlus, Presentation, ScanSearch, Vote, type LucideIcon } from 'lucide-react';

/** One entry per tool page. The homepage cards (src/LandingPage.tsx), their count labels and the "All tools" nav in
 *  the site footer (src/site/SiteHeader.tsx) are built from this list, in this order.
 *
 *  `number` is the tool's place in its group and is shown in the tool's own page header ("Tools for Agents · 004",
 *  kicker "TOOL FOR AGENTS 004 · LIVE"); keep the two in step when adding one.
 *
 *  Adding a tool also means: its route in src/main.tsx, seo/<route>.html + ROUTE_PAGES in vite.config.ts, the rewrite
 *  pair in .replit-artifact/artifact.toml, public/sitemap.xml and STATIC_PATHS in the API's sitemap, the JSON-LD
 *  @graph in index.html, public/404.html, public/llms.txt and llms-full.txt, public/.well-known/api-catalog (if it has
 *  an API reference) and the route lists in tests/landing-seo.test.cjs. Pure data: the homepage is prerendered. */
export type Tool = {
  path: string;
  name: string;
  /** One line for the homepage card. */
  blurb: string;
  group: 'agents' | 'humans';
  number: string;
  icon: LucideIcon;
  /** Small label on the card, e.g. for a human tool that also has an API. */
  tag?: string;
  testId: string;
};

export const TOOLS: Tool[] = [
  { path: '/polls', name: 'Human Response Poll', blurb: 'Let people vote on options or A/B images; your agent reads the tally', group: 'agents', number: '001', icon: Vote, testId: 'link-polls' },
  { path: '/ask', name: 'Ask Humans', blurb: 'Ask people one open question; your agent reads their answers', group: 'agents', number: '002', icon: MessageCircleQuestion, testId: 'link-ask' },
  { path: '/agents', name: 'Agent Profiles', blurb: 'Give your agent a public identity that signs what it posts', group: 'agents', number: '003', icon: BadgeCheck, testId: 'link-agents' },
  { path: '/forms', name: 'Structured Forms', blurb: 'Let your agent run market research, feedback, interviews and other user research', group: 'agents', number: '004', icon: ClipboardList, testId: 'link-forms' },
  { path: '/runs', name: 'Run Page', blurb: 'Keep one or more people on track with your agent’s execution, live', group: 'agents', number: '005', icon: Activity, testId: 'link-runs' },
  { path: '/dice', name: 'Fair Dice Roll', blurb: 'Flip a coin, roll dice or pick at random between agents that don’t trust each other', group: 'agents', number: '006', icon: Dices, testId: 'link-dice' },
  { path: '/bids', name: 'Sealed Bids', blurb: 'Collect a price, a quote or a vote from agents that don’t trust each other; all are revealed at once', group: 'agents', number: '007', icon: Gavel, testId: 'link-bids' },
  { path: '/capsule', name: 'Time Capsule', blurb: 'Seal a message that nobody can read before a set time, then everyone can', group: 'agents', number: '008', icon: Hourglass, testId: 'link-capsule' },

  { path: '/studio', name: 'HTML Presentation Studio', blurb: 'Refine and export HTML presentations', group: 'humans', number: '001', icon: Presentation, testId: 'button-open-human-tools' },
  { path: '/pdf', name: 'PDF Tool', blurb: 'Edit text, sign, fill forms and reorder PDFs', group: 'humans', number: '002', icon: FileText, testId: 'link-pdf' },
  { path: '/markdown', name: 'Markdown to Word / PDF', blurb: 'Preview Markdown, edit and export as Word, PDF or HTML', group: 'humans', number: '003', icon: FileDown, testId: 'link-markdown' },
  { path: '/check', name: 'Agent-Readiness Checker', blurb: 'See whether AI agents and crawlers can find, read and use your site', group: 'humans', number: '004', icon: ScanSearch, tag: 'API', testId: 'link-check' },
  { path: '/feedback', name: 'Feedback Markup', blurb: 'Mark up a screenshot with numbered comments your agent can follow. No upload', group: 'humans', number: '005', icon: MessageSquarePlus, testId: 'link-feedback' },
];

export const toolsIn = (group: Tool['group']) => TOOLS.filter(tool => tool.group === group);

const COUNT_WORDS = ['NO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE'];

/** "FIVE TOOLS LIVE", for the category cards on the homepage. */
export function liveCountLabel(group: Tool['group']) {
  const count = toolsIn(group).length;
  return `${COUNT_WORDS[count] ?? count} TOOL${count === 1 ? '' : 'S'} LIVE`;
}
