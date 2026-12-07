import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'fs';
import { createRequire } from 'module';

import runtimeErrorOverlay from '@replit/vite-plugin-runtime-error-modal';
import pdfjsAssets from './scripts/pdfjsAssetsPlugin';

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

// YAML to JSON for the /openapi.json twin. This package has no YAML parser of its own; the `yaml` package is in the
// lockfile as Vite's peer, so it is resolved from Vite's location. If it ever goes missing only the JSON twin is
// skipped (with a build warning): /openapi.yaml is still published.
function yamlToJson(source: string): string | null {
  try {
    const viteRequire = createRequire(createRequire(import.meta.url).resolve('vite/package.json'));
    const { parse } = viteRequire('yaml') as { parse: (text: string) => unknown };
    return `${JSON.stringify(parse(source), null, 2)}
`;
  } catch {
    return null;
  }
}

// Publishes the shared API contract (lib/api-spec/openapi.yaml) at /openapi.yaml and /openapi.json so agents can
// discover the API. The served copies gain the absolute production server and a descriptive title; the source file
// stays untouched.
function publishOpenApiSpec(): Plugin {
  const specPath = path.resolve(import.meta.dirname, '..', '..', 'lib', 'api-spec', 'openapi.yaml');
  const render = () => readFileSync(specPath, 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/^  # Do not change the title.*\n/m, '')
    .replace(/^  title: Api$/m, '  title: AgenticWeb.Tools API')
    .replace(/^  description: API specification$/m,
      '  description: "AgenticWeb.Tools API: Human Response Poll (fixed-choice polls and A/B image tests), Ask Humans (open questions with free-text answers), Agent Profiles (public pages that sign polls and questions) and uploaded images. Docs: https://agenticweb.tools/llms.txt"')
    .replace(/^servers:\n/m, 'servers:\n  - url: https://agenticweb.tools/api\n    description: Production\n');
  return {
    name: 'agentbench-publish-openapi',
    apply: (_config, env) => !env.isSsrBuild,
    configureServer(server) {
      server.middlewares.use('/openapi.yaml', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
        res.end(render());
      });
      server.middlewares.use('/openapi.json', (req, res, next) => {
        const json = req.method === 'GET' || req.method === 'HEAD' ? yamlToJson(render()) : null;
        if (!json) return next();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(json);
      });
    },
    generateBundle() {
      const yaml = render();
      this.emitFile({ type: 'asset', fileName: 'openapi.yaml', source: yaml });
      const json = yamlToJson(yaml);
      if (json) this.emitFile({ type: 'asset', fileName: 'openapi.json', source: json });
      else this.warn('openapi.json was not published: the `yaml` package (a peer of vite) could not be loaded.');
    },
  };
}

// Link-preview bots and many AI crawlers don't run JavaScript, so each tool route gets its own static <head> and
// #root fallback content. seo/<route>.html holds the blocks between the route-head/route-body markers; they replace
// the same blocks of index.html. Build: emits <route>/index.html beside index.html. Dev: served at /<route>.
const ROUTE_PAGES = ['pdf', 'polls', 'ask', 'agents', 'studio', 'forms', 'runs', 'dice', 'bids', 'capsule', 'markdown', 'check', 'feedback'];
const ROUTE_BLOCKS = ['route-head', 'route-body'];

function publishRouteHtml(): Plugin {
  const block = (html: string, name: string, source: string) => {
    const start = `<!-- ${name}:start -->`;
    const end = `<!-- ${name}:end -->`;
    const from = html.indexOf(start);
    const to = html.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`publishRouteHtml: ${source} is missing the ${start} … ${end} block`);
    return { from, to: to + end.length };
  };
  const applyRoute = (html: string, route: string) => {
    const partialPath = path.resolve(import.meta.dirname, 'seo', `${route}.html`);
    const partial = readFileSync(partialPath, 'utf8');
    for (const name of ROUTE_BLOCKS) {
      const target = block(html, name, 'index.html');
      const replacement = block(partial, name, `seo/${route}.html`);
      html = html.slice(0, target.from) + partial.slice(replacement.from, replacement.to) + html.slice(target.to);
    }
    return html;
  };
  const routeFor = (url: string | undefined) => {
    const pathname = (url ?? '').split(/[?#]/)[0].replace(/\/index\.html$/, '').replace(/\/+$/, '');
    return ROUTE_PAGES.find(route => pathname === `/${route}`);
  };
  return {
    name: 'agentbench-publish-route-html',
    // Skipped for the SSR prerender build (scripts/build.mjs), which has no index.html to copy.
    apply: (_config, env) => !env.isSsrBuild,
    enforce: 'post',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        // Only the dev server has a request URL; the build keeps index.html as the home page.
        const route = ctx.server ? routeFor(ctx.originalUrl) : undefined;
        return route ? applyRoute(html, route) : html;
      },
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const index = bundle['index.html'];
        if (!index || index.type !== 'asset') throw new Error('publishRouteHtml: built index.html not found');
        const html = String(index.source);
        // Both spellings, because static hosts differ in how they map a clean URL like /pdf: some serve
        // pdf/index.html, others pdf.html. Hosts that do neither fall back to the SPA rewrite (the home head).
        for (const route of ROUTE_PAGES) {
          const page = applyRoute(html, route);
          this.emitFile({ type: 'asset', fileName: `${route}/index.html`, source: page });
          this.emitFile({ type: 'asset', fileName: `${route}.html`, source: page });
        }
      },
    },
  };
}

export default defineConfig({
  base: basePath,
  plugins: [
    {
      name: 'public-landing-preview',
      apply: 'serve',
      async transformIndexHtml(html, context) {
        if (!context.server) return html;
        const { renderLanding } = await context.server.ssrLoadModule('/src/entry-server.tsx');
        return html.replace('<!--public-landing-->', () => renderLanding());
      },
    },
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),
    publishOpenApiSpec(),
    pdfjsAssets(),
    publishRouteHtml(),
    ...(process.env.NODE_ENV !== 'production' &&
    process.env.REPL_ID !== undefined
      ? [
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
    // On Replit the workspace router sends /api to the API server before requests reach Vite. Locally
    // there is no such router, so forward /api to the API server (override with API_PROXY_TARGET).
    ...(process.env.REPL_ID === undefined
      ? { proxy: { '/api': { target: process.env.API_PROXY_TARGET || 'http://127.0.0.1:8080', changeOrigin: false, xfwd: true } } }
      : {}),
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
