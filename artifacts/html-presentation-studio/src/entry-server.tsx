import { renderToString } from 'react-dom/server';
import { Router } from 'wouter';
import { LandingPage } from './LandingPage';

// Only public marketing content is imported by the build-time renderer. The landing page uses wouter links, which
// need a fixed location on the server.
export function renderLanding() {
  return renderToString(<Router ssrPath="/"><LandingPage /></Router>);
}
