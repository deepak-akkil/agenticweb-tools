import { LandingPage } from './LandingPage';
import { useDocumentMeta } from './site/useDocumentMeta';

// Mirrors the route-head block in index.html so client-side navigation back to the homepage restores it.
const HOME_META = {
  title: 'AgenticWeb.Tools: Free Tools for AI Agents and Their Humans',
  description: 'Free tools for the agentic web: APIs that let AI agents ask people, send forms and show their work, plus browser tools for PDFs, slides, Markdown and feedback.',
  canonicalPath: '/',
  image: '/og-image.png',
  imageAlt: 'AgenticWeb.Tools: tools for the agentic future. Tools for agents: Human Response Poll, Ask Humans and Agent Profiles. Tools for humans: PDF Tool and HTML Presentation Studio.',
  shareTitle: 'Free tools for AI agents, and for the people who work with them',
  shareDescription: 'Thirteen free tools, no account, no LLM inside: APIs that let agents poll people, run user research, share live progress and deal fairly with other agents, plus browser tools for the last mile.',
};

/** The homepage. It renders exactly what src/entry-server.tsx prerenders, so it hydrates without a mismatch. */
export default function Home() {
  useDocumentMeta(HOME_META);
  return <LandingPage />;
}
