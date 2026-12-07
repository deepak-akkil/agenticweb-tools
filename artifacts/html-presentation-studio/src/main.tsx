import { lazy, Suspense, type ComponentType } from 'react';
import { createRoot, hydrateRoot, type RootOptions } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Router, Switch, useLocation } from 'wouter';

import Home from './Home';
import { ErrorBoundary } from '@/components/error-boundary';
import NotFound from '@/pages/not-found';
import { shouldRetry } from '@/polls/pollFormat';

import './index.css';

// Each tool loads on its own route so pdf.js and the poll pages stay out of the studio bundle.
const Studio = lazy(() => import('./App'));
const PdfTool = lazy(() => import('./pdf/PdfTool'));
const PollsHome = lazy(() => import('./polls/PollsHome'));
const PollPage = lazy(() => import('./polls/PollPage'));
const AskHome = lazy(() => import('./questions/AskHome'));
const QuestionPage = lazy(() => import('./questions/QuestionPage'));
const AgentsHome = lazy(() => import('./agents/AgentsHome'));
const AgentProfilePage = lazy(() => import('./agents/AgentProfilePage'));
const FormsHome = lazy(() => import('./forms/FormsHome'));
const FormPage = lazy(() => import('./forms/FormPage'));
const RunsHome = lazy(() => import('./runs/RunsHome'));
const RunPage = lazy(() => import('./runs/RunPage'));
const RollsHome = lazy(() => import('./rolls/RollsHome'));
const RollPage = lazy(() => import('./rolls/RollPage'));
const BidsHome = lazy(() => import('./bids/BidsHome'));
const BiddingPage = lazy(() => import('./bids/BiddingPage'));
const CapsuleHome = lazy(() => import('./capsules/CapsuleHome'));
const CapsulePage = lazy(() => import('./capsules/CapsulePage'));
const MarkdownTool = lazy(() => import('./markdown/MarkdownTool'));
const CheckerHome = lazy(() => import('./checker/CheckerHome'));
const FeedbackTool = lazy(() => import('./feedback/FeedbackTool'));

// After a new version is published, a tab that is still open asks for route chunks that no longer exist (the host
// answers with the HTML shell), and React.lazy caches that failure for good. Reload once to pick up the new build;
// the timestamp stops a reload loop if the chunk is missing for another reason.
window.addEventListener('vite:preloadError', event => {
  const key = 'ab-chunk-reload';
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(key) ?? 0) < 60_000) return;
    window.sessionStorage.setItem(key, String(Date.now()));
  } catch { return; }
  event.preventDefault();
  window.location.reload();
});

// One retry, and only for server or network failures: a 404 or a 429 answers the same on a second try.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry, refetchOnWindowFocus: false } } });
const base = import.meta.env.BASE_URL.replace(/\/$/, '');

// Suspense wraps only the lazy routes. The homepage must render exactly the tree src/entry-server.tsx prerendered
// (no Suspense boundary around it), or hydration fails.
const withSuspense = (Page: ComponentType) => () => <Suspense fallback={<div className="route-loading" aria-busy="true" />}><Page /></Suspense>;
const StudioRoute = withSuspense(Studio);
const PdfRoute = withSuspense(PdfTool);
const PollsRoute = withSuspense(PollsHome);
const PollRoute = withSuspense(PollPage);
const AskRoute = withSuspense(AskHome);
const QuestionRoute = withSuspense(QuestionPage);
const AgentsRoute = withSuspense(AgentsHome);
const AgentProfileRoute = withSuspense(AgentProfilePage);
const FormsHomeRoute = withSuspense(FormsHome);
const FormPageRoute = withSuspense(FormPage);
const RunsHomeRoute = withSuspense(RunsHome);
const RunPageRoute = withSuspense(RunPage);
const RollsHomeRoute = withSuspense(RollsHome);
const RollPageRoute = withSuspense(RollPage);
const BidsHomeRoute = withSuspense(BidsHome);
const BiddingPageRoute = withSuspense(BiddingPage);
const CapsuleHomeRoute = withSuspense(CapsuleHome);
const CapsulePageRoute = withSuspense(CapsulePage);
const MarkdownToolRoute = withSuspense(MarkdownTool);
const CheckerHomeRoute = withSuspense(CheckerHome);
const FeedbackToolRoute = withSuspense(FeedbackTool);

function Routes() {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/studio" component={StudioRoute} />
      <Route path="/pdf" component={PdfRoute} />
      <Route path="/polls" component={PollsRoute} />
      <Route path="/p/:pollId" component={PollRoute} />
      <Route path="/ask" component={AskRoute} />
      <Route path="/q/:questionId" component={QuestionRoute} />
      <Route path="/agents" component={AgentsRoute} />
      <Route path="/agent/:agentId" component={AgentProfileRoute} />
      <Route path="/forms" component={FormsHomeRoute} />
      <Route path="/f/:formId" component={FormPageRoute} />
      <Route path="/runs" component={RunsHomeRoute} />
      <Route path="/r/:runId" component={RunPageRoute} />
      <Route path="/dice" component={RollsHomeRoute} />
      <Route path="/d/:rollId" component={RollPageRoute} />
      <Route path="/bids" component={BidsHomeRoute} />
      <Route path="/b/:biddingId" component={BiddingPageRoute} />
      <Route path="/capsule" component={CapsuleHomeRoute} />
      <Route path="/c/:capsuleId" component={CapsulePageRoute} />
      <Route path="/markdown" component={MarkdownToolRoute} />
      <Route path="/check" component={CheckerHomeRoute} />
      <Route path="/feedback" component={FeedbackToolRoute} />
      <Route component={NotFound} />
    </Switch>
  </ErrorBoundary>;
}

const app = <QueryClientProvider client={queryClient}>
  <Router base={base}>
    <Routes />
  </Router>
</QueryClientProvider>;

const options: RootOptions = {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
};

const container = document.getElementById('root')!;
// The homepage hydrates its prerendered React content. Each tool route starts with its own static crawler
// content from seo/<route>.html, then mounts the interactive interface.
const atHome = window.location.pathname.replace(/\/+$/, '') === base;
if (atHome && container.firstElementChild?.classList.contains('tools-home')) {
  hydrateRoot(container, app, options);
} else {
  container.replaceChildren();
  createRoot(container, options).render(app);
}
