import { ArrowUpRight, Bot, Presentation } from 'lucide-react';
import { Link } from 'wouter';
import { SiteFooter, SiteHeader } from './site/SiteHeader';
import { liveCountLabel, toolsIn, type Tool } from './site/tools';

// One card link per tool, from the catalog in src/site/tools.ts.
function ToolLinks({ group }: { group: Tool['group'] }) {
  return <div className="tool-link-stack">
    {toolsIn(group).map(tool => <Link key={tool.path} href={tool.path} className={`human-tool-link ${group === 'agents' ? 'agent-tool-link' : ''}`} data-testid={tool.testId}>
      <span className="human-tool-icon"><tool.icon size={17} /></span>
      <span className="human-tool-copy"><strong>{tool.name}{tool.tag && <em className="tool-link-tag">{tool.tag}</em>}</strong><small>{tool.blurb}</small></span>
      <ArrowUpRight size={17} aria-hidden="true" />
    </Link>)}
  </div>;
}

/** The public homepage. Rendered to static HTML at build time (src/entry-server.tsx) and hydrated by the app, so it
 *  must stay free of browser APIs and project data, and render identically on the server and in the browser. */
export function LandingPage() {
  return <main className="tools-home" aria-labelledby="tools-home-title">
    <SiteHeader />
    <section className="tools-home-content">
      <div className="tools-home-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> API-FIRST SERVICES + HUMAN LAST-MILE TOOLS</span>
          <h1 id="tools-home-title">A collection of tools<br />for the <em>agentic future.</em></h1>
          <p>Agents need practical services they can call directly. People need a fast way to finish the work agents get almost right. Free forever, no account, no LLM inside.</p>
        </div>
        <div className="tools-home-showcase" aria-hidden="true">
          <div className="showcase-orbit showcase-orbit-one" />
          <div className="showcase-orbit showcase-orbit-two" />
          <div className="showcase-window">
            <div className="showcase-window-top"><span className="showcase-window-mark">A</span><span>AGENTICWEB <i>/</i> TOOLS STUDIO</span><span className="showcase-window-live"><i /> LIVE</span></div>
            <div className="showcase-window-body">
              <div className="showcase-window-kicker">HUMAN TOOL <span>001</span></div>
              <div className="showcase-slides">
                <div className="showcase-slide-back" />
                <div className="showcase-slide-front"><span>IDEAS, MADE<br /><em>presentable.</em></span><i /></div>
              </div>
              <div className="showcase-tool-row"><span className="showcase-tool-icon"><Presentation size={13} /></span><span><b>Presentation Studio</b><small>Shape the story, your way.</small></span><ArrowUpRight size={14} /></div>
            </div>
          </div>
          <div className="showcase-orbit-label"><span /> BUILT FOR BOTH SIDES</div>
        </div>
      </div>

      <div className="tools-category-grid">
        <section className="tools-category-card agents-category" aria-labelledby="agents-title">
          <div className="category-topline">
            <span className="category-icon"><Bot size={20} /></span>
            <span className="category-status">{liveCountLabel('agents')}</span>
          </div>
          <div className="category-copy">
            <span className="category-eyebrow">01 / DIRECT, NON-LLM SERVICES</span>
            <h2 id="agents-title">Tools for Agents</h2>
            <p>New capabilities agents can call directly: asking humans a question, collecting typed answers, and running under a person’s eye—without an LLM built into the tool.</p>
          </div>
          <ToolLinks group="agents" />
        </section>

        <section className="tools-category-card humans-category" aria-labelledby="humans-title">
          <div className="category-topline">
            <span className="category-icon"><Presentation size={20} /></span>
            <span className="category-status available-status">{liveCountLabel('humans')}</span>
          </div>
          <div className="category-copy">
            <span className="category-eyebrow">02 / HUMAN LAST-MILE WORK</span>
            <h2 id="humans-title">Tools for Humans</h2>
            <p>When an agent gets 95% there, make the final edits and checks yourself, and tell it exactly what to fix.</p>
          </div>
          <ToolLinks group="humans" />
        </section>
      </div>
      <SiteFooter />
    </section>
  </main>;
}
