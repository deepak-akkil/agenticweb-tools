// Run after the production build: node --test tests/landing-seo.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist/public');
const read = file => fs.readFileSync(path.join(output, file), 'utf8');
const html = read('index.html');

test('search-engine favicon links resolve to correctly sized PNGs and an ICO', () => {
  for (const size of [48, 96]) {
    const name = `favicon-${size}x${size}.png`;
    assert.ok(html.includes(`sizes="${size}x${size}" href="/${name}"`));
    const png = fs.readFileSync(path.join(output, name));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  assert.ok(html.includes('href="/favicon.ico"'));
  const ico = fs.readFileSync(path.join(output, 'favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
});

// One entry per tool page: its route, and the component whose useDocumentMeta call mirrors seo/<route>.html.
// Add new tool pages here (see "Adding a tool page" in the repo README for the other places).
const TOOLS = {
  polls: 'src/polls/PollsHome.tsx',
  ask: 'src/questions/AskHome.tsx',
  agents: 'src/agents/AgentsHome.tsx',
  forms: 'src/forms/FormsHome.tsx',
  runs: 'src/runs/RunsHome.tsx',
  dice: 'src/rolls/RollsHome.tsx',
  bids: 'src/bids/BidsHome.tsx',
  capsule: 'src/capsules/CapsuleHome.tsx',
  studio: 'src/App.tsx',
  pdf: 'src/pdf/PdfTool.tsx',
  markdown: 'src/markdown/MarkdownTool.tsx',
  check: 'src/checker/CheckerHome.tsx',
  feedback: 'src/feedback/FeedbackTool.tsx',
};
const TOOL_ROUTES = Object.keys(TOOLS);
// Tools with an API: each publishes its reference at /<route>/llms.txt. The value lists the error codes that
// reference has to explain (not every API has a per-network cap).
const API_DOC_ROUTES = {
  polls: ['cross_site', 'network_limit', 'rate_limited'],
  ask: ['cross_site', 'network_limit', 'rate_limited'],
  agents: ['cross_site', 'network_limit', 'rate_limited'],
  forms: ['cross_site', 'network_limit', 'rate_limited'],
  runs: ['cross_site', 'rate_limited'],
  // Rolls have no human-only action, so nothing is refused across sites.
  dice: ['rate_limited', 'roll_closed', 'roll_full', 'roll_locked'],
  // Bids and capsules have no human-only action either.
  bids: ['rate_limited', 'bidding_closed', 'bidding_full', 'bidding_locked'],
  capsule: ['rate_limited', 'invalid_input', 'unauthorized'],
  check: ['cross_site', 'rate_limited'],
};
// The MCP endpoint offers these tools' operations, so their references must point to it.
const MCP_ROUTES = ['polls', 'ask', 'agents', 'forms', 'runs', 'dice', 'bids', 'capsule'];

const decode = text => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const routeHead = page => page.slice(page.indexOf('<!-- route-head:start -->'), page.indexOf('<!-- route-head:end -->'));
// Visible text, lower-cased: catches a name split across tags (e.g. "AgenticWeb.Tools<span>.tools</span>") or in another case.
const plainText = content => content.replace(/<[^>]*>/g, '').toLowerCase();
const meta = (page, attribute, key) => {
  const match = page.match(new RegExp(`<meta ${attribute}="${key}" content="([^"]*)"`));
  return match ? decode(match[1]) : null;
};
const titleOf = page => decode(page.match(/<title>([^<]*)<\/title>/)[1]);
const jsonLd = page => [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap(block => {
  const data = JSON.parse(block[1]);
  return data['@graph'] ?? [data];
});
const pngSize = file => {
  const png = fs.readFileSync(file);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} is not a PNG`);
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
};
// A string property of the object passed to useDocumentMeta (or of the studio's STUDIO_META) in a component source.
function clientMeta(file, key) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const start = source.search(/useDocumentMeta\(\{|const STUDIO_META = \{/);
  assert.ok(start >= 0, `${file} has no useDocumentMeta call`);
  const match = source.slice(start, source.indexOf('}', start)).match(new RegExp(`\\b${key}: '((?:[^'\\\\]|\\\\.)*)'`));
  return match ? match[1].replace(/\\(.)/g, '$1') : null;
}
const toolPages = Object.fromEntries(TOOL_ROUTES.map(route => [route, read(`${route}/index.html`)]));

test('the actual static output includes the public landing body, without JavaScript', () => {
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  for (const copy of [
    'A collection of tools', 'agentic future.', 'Tools for Agents', 'Tools for Humans',
    'Agents need practical services they can call directly.',
    // Eight Tools for Agents, five Tools for Humans.
    'EIGHT TOOLS LIVE', 'FIVE TOOLS LIVE', 'Human Response Poll', 'Ask Humans', 'Agent Profiles', 'Structured Forms', 'Run Page',
    'Fair Dice Roll', 'Sealed Bids', 'Time Capsule', 'PDF Tool', 'HTML Presentation Studio', 'Refine and export HTML presentations',
    'Markdown to Word / PDF', 'Agent-Readiness Checker', 'Feedback Markup',
    'Free forever', 'hello@agenticweb.tools',
  ]) assert.ok(html.includes(copy), `Missing public content: ${copy}`);
  // The homepage is for discovery: it links to each tool's own page, which carries the detail and FAQ.
  for (const route of TOOL_ROUTES) assert.ok(html.includes(`href="/${route}"`), `Missing link to /${route}`);
  assert.ok(!html.includes('<!--public-landing-->'));
  assert.ok(!html.includes('class="studio '), 'The private editor must not be prerendered');
  assert.ok(html.includes('application/ld+json'));
});

test('the homepage describes every tool in its structured data', () => {
  const graph = jsonLd(html);
  for (const route of TOOL_ROUTES) {
    const app = graph.find(node => node.url === `https://agenticweb.tools/${route}`);
    assert.ok(app, `The homepage JSON-LD has no entry for /${route}`);
    assert.equal(app['@type'], 'WebApplication');
    assert.equal(app.offers.price, '0');
    assert.equal(app.isAccessibleForFree, true);
  }
  for (const route of Object.keys(API_DOC_ROUTES)) {
    assert.ok(html.includes(`<link rel="alternate" type="text/markdown"`) && html.includes(`href="https://agenticweb.tools/${route}/llms.txt"`), `No alternate link to /${route}/llms.txt`);
  }
});

test('both social cards point to a real 1200 × 630 PNG included in the static build', () => {
  const og = html.match(/property="og:image" content="([^"]+)"/)?.[1];
  const twitter = html.match(/name="twitter:image" content="([^"]+)"/)?.[1];
  assert.equal(og, 'https://agenticweb.tools/og-image.png');
  assert.equal(twitter, og);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /property="og:image:alt" content="[^"]+"/);
  assert.match(html, /name="twitter:image:alt" content="[^"]+"/);
  assert.deepEqual(pngSize(path.join(output, new URL(og).pathname)), [1200, 630]);
});

test('the share-image size hints live inside the swapped head block', () => {
  // Server-rendered poll, question and profile pages replace the route-head block and may use someone's own image,
  // so hints describing the site's 1200 × 630 PNGs must not sit outside it.
  for (const [file, page] of [['index.html', html], ...TOOL_ROUTES.map(route => [`${route}/index.html`, toolPages[route]])]) {
    const head = routeHead(page);
    const outside = page.replace(head, '');
    for (const hint of ['og:image:type', 'og:image:width', 'og:image:height']) {
      assert.ok(head.includes(`property="${hint}"`), `${hint} is missing from the route head of ${file}`);
      assert.ok(!outside.includes(`property="${hint}"`), `${hint} sits outside the route head of ${file}`);
    }
  }
});

test('public search and agent references consistently use the deployed domain', () => {
  const publicFiles = [
    'index.html',
    ...TOOL_ROUTES.flatMap(route => [`${route}/index.html`, `${route}.html`]),
    ...Object.keys(API_DOC_ROUTES).map(route => `${route}/llms.txt`),
    '404.html',
    'sitemap.xml',
    'robots.txt',
    'llms.txt',
    'llms-full.txt',
    'openapi.yaml',
    'openapi.json',
    '.well-known/api-catalog',
  ];
  for (const file of publicFiles) {
    const content = read(file);
    assert.ok(!plainText(content).includes('agentbench.tools'), `Old domain remains in ${file}`);
    // 404.html only has site-relative links.
    if (file !== '404.html') assert.ok(content.includes('https://agenticweb.tools'), `New domain is missing from ${file}`);
  }

  assert.match(html, /<link rel="canonical" href="https:\/\/agenticweb\.tools\/"/);
  assert.match(html, /property="og:url" content="https:\/\/agenticweb\.tools\/"/);
  assert.match(html, /name="twitter:image" content="https:\/\/agenticweb\.tools\/og-image\.png"/);
});

test('every tool page has its own static head and body', () => {
  for (const route of TOOL_ROUTES) {
    for (const file of [`${route}/index.html`, `${route}.html`]) {
      const page = read(file);
      assert.match(page, new RegExp(`<link rel="canonical" href="https://agenticweb\\.tools/${route}"`), `Wrong canonical in ${file}`);
      assert.equal(meta(page, 'property', 'og:url'), `https://agenticweb.tools/${route}`, `Wrong og:url in ${file}`);
      assert.equal((page.match(/<h1\b/g) || []).length, 1, `${file} needs exactly one h1`);
      assert.ok(page.includes('class="ab-static"'), `${file} has no static body`);
      jsonLd(page);
    }
    assert.ok(read('sitemap.xml').includes(`<loc>https://agenticweb.tools/${route}</loc>`), `/${route} is missing from sitemap.xml`);
  }
});

test('every tool page has a specific, search-friendly title and description', () => {
  const pages = [['/', html], ...TOOL_ROUTES.map(route => [`/${route}`, toolPages[route]])];
  const seen = { title: new Map(), description: new Map(), ogTitle: new Map(), ogDescription: new Map() };
  for (const [url, page] of pages) {
    const fields = {
      title: titleOf(page),
      description: meta(page, 'name', 'description'),
      ogTitle: meta(page, 'property', 'og:title'),
      ogDescription: meta(page, 'property', 'og:description'),
    };
    assert.ok(fields.title.length < 65, `${url}: title is ${fields.title.length} characters: ${fields.title}`);
    assert.ok(fields.description.length >= 110 && fields.description.length <= 165, `${url}: description is ${fields.description.length} characters`);
    for (const [name, value] of Object.entries(fields)) {
      assert.ok(value, `${url}: ${name} is missing`);
      assert.ok(!seen[name].has(value), `${url} and ${seen[name].get(value)} share the same ${name}`);
      seen[name].set(value, url);
    }
    // Share text is present for both networks and matches between them.
    assert.equal(meta(page, 'name', 'twitter:title'), fields.ogTitle, `${url}: twitter:title differs from og:title`);
    assert.equal(meta(page, 'name', 'twitter:description'), fields.ogDescription, `${url}: twitter:description differs from og:description`);
    assert.equal(meta(page, 'property', 'og:type'), 'website', `${url}: og:type`);
    assert.equal(meta(page, 'name', 'twitter:card'), 'summary_large_image', `${url}: twitter:card`);
    assert.ok(meta(page, 'property', 'og:image:alt'), `${url}: og:image:alt is missing`);
    // No ranking claims.
    assert.doesNotMatch(`${fields.title} ${fields.description}`, /\bbest\b|#1|number one/i, `${url}: claim in title or description`);
  }
});

test('every tool page has its own 1200 × 630 share image', () => {
  const images = new Map();
  for (const route of TOOL_ROUTES) {
    const page = toolPages[route];
    const image = meta(page, 'property', 'og:image');
    assert.equal(image, `https://agenticweb.tools/og-${route}.png`, `/${route} does not use its own share image`);
    assert.equal(meta(page, 'name', 'twitter:image'), image, `/${route}: twitter:image differs from og:image`);
    assert.ok(!images.has(image), `/${route} shares its image with ${images.get(image)}`);
    images.set(image, `/${route}`);
    assert.deepEqual(pngSize(path.join(output, `og-${route}.png`)), [1200, 630], `og-${route}.png is not 1200 × 630`);
  }
});

test('every tool page describes itself as a free web application, with breadcrumbs and a visible FAQ', () => {
  for (const route of TOOL_ROUTES) {
    const page = toolPages[route];
    const graph = jsonLd(page);
    const app = graph.find(node => node['@type'] === 'WebApplication' || node['@type'] === 'SoftwareApplication');
    assert.ok(app, `/${route} has no application entry`);
    assert.equal(app.url, `https://agenticweb.tools/${route}`);
    assert.equal(app.image, `https://agenticweb.tools/og-${route}.png`);
    assert.equal(app.operatingSystem, 'Any');
    assert.equal(app.isAccessibleForFree, true);
    assert.equal(app.offers.price, '0');
    assert.ok(app.name && app.description && app.applicationCategory, `/${route}: application entry is incomplete`);
    // Nothing the page cannot support.
    assert.ok(!('aggregateRating' in app) && !('review' in app), `/${route} claims ratings or reviews`);
    const crumbs = graph.find(node => node['@type'] === 'BreadcrumbList');
    assert.ok(crumbs, `/${route} has no breadcrumbs`);
    assert.equal(crumbs.itemListElement.at(-1).item, `https://agenticweb.tools/${route}`);
    // An FAQ is only marked up where the page shows those questions.
    const faq = graph.find(node => node['@type'] === 'FAQPage');
    if (faq) {
      const headings = new Set([...page.matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/g)].map(match => decode(match[1].replace(/<[^>]*>/g, ''))));
      for (const question of faq.mainEntity) assert.ok(headings.has(question.name), `/${route}: FAQ question is not on the page: ${question.name}`);
    }
  }
});

test('the client-side head of every tool page equals its static head', () => {
  for (const [route, component] of Object.entries(TOOLS)) {
    const page = toolPages[route];
    assert.equal(clientMeta(component, 'title'), titleOf(page), `${component}: title differs from seo/${route}.html`);
    assert.equal(clientMeta(component, 'description'), meta(page, 'name', 'description'), `${component}: description differs from seo/${route}.html`);
    assert.equal(clientMeta(component, 'shareTitle'), meta(page, 'property', 'og:title'), `${component}: shareTitle differs from og:title`);
    assert.equal(clientMeta(component, 'shareDescription'), meta(page, 'property', 'og:description'), `${component}: shareDescription differs from og:description`);
    assert.equal(clientMeta(component, 'imageAlt'), meta(page, 'property', 'og:image:alt'), `${component}: imageAlt differs from og:image:alt`);
    assert.equal(clientMeta(component, 'image'), `/og-${route}.png`, `${component}: image`);
    assert.equal(clientMeta(component, 'canonicalPath'), `/${route}`, `${component}: canonicalPath`);
  }
  const home = fs.readFileSync(path.join(root, 'src/Home.tsx'), 'utf8');
  for (const value of [titleOf(html), meta(html, 'name', 'description'), meta(html, 'property', 'og:title'), meta(html, 'property', 'og:description')]) {
    assert.ok(home.includes(`'${value.replace(/'/g, "\\'")}'`), `src/Home.tsx does not carry the homepage head string: ${value}`);
  }
});

test('tool pages link to their closely related tools in the body', () => {
  const related = {
    polls: ['ask', 'forms', 'runs', 'agents'], ask: ['polls', 'forms', 'runs', 'agents'], agents: ['polls', 'ask', 'forms', 'runs'],
    forms: ['polls', 'ask', 'runs', 'agents'], runs: ['polls', 'ask', 'forms', 'agents'], check: ['polls', 'ask', 'forms', 'runs', 'agents'],
    dice: ['polls', 'ask', 'forms', 'runs', 'agents', 'bids', 'capsule'],
    bids: ['polls', 'ask', 'forms', 'runs', 'agents', 'dice', 'capsule'],
    capsule: ['polls', 'ask', 'forms', 'runs', 'agents', 'dice', 'bids'],
    pdf: ['feedback', 'markdown'], feedback: ['pdf', 'markdown'], markdown: ['pdf', 'feedback'], studio: ['pdf', 'markdown', 'feedback'],
  };
  for (const [route, others] of Object.entries(related)) {
    const main = toolPages[route].slice(toolPages[route].indexOf('<main>'), toolPages[route].indexOf('</main>'));
    for (const other of others) assert.ok(main.includes(`href="/${other}"`), `/${route} does not link to /${other} in its body`);
  }
});

test('agents can discover the API: spec in YAML and JSON, API catalog, robots', () => {
  const spec = JSON.parse(read('openapi.json'));
  assert.match(spec.openapi, /^3\.1/);
  assert.equal(spec.servers[0].url, 'https://agenticweb.tools/api');
  for (const apiPath of ['/polls', '/questions', '/agents']) assert.ok(spec.paths[apiPath], `openapi.json has no ${apiPath}`);
  assert.ok(read('openapi.yaml').includes('https://agenticweb.tools/api'));

  const catalog = JSON.parse(read('.well-known/api-catalog'));
  const links = catalog.linkset.flatMap(entry => Object.values(entry).filter(Array.isArray).flat().map(link => link.href));
  for (const href of links) {
    if (href.includes('/api/')) continue; // served by the API server, not the static build
    const file = new URL(href).pathname.slice(1);
    assert.ok(fs.existsSync(path.join(output, file)), `api-catalog links to ${href}, which is not in the build`);
  }
  assert.ok(catalog.linkset.some(entry => entry.anchor === 'https://agenticweb.tools/api/mcp'), 'api-catalog does not list the MCP endpoint');

  // The API is the product: robots.txt must not tell robots-honouring agents to stay out of it.
  assert.doesNotMatch(read('robots.txt'), /^Disallow:\s*\/api\/?\s*$/m);
  for (const route of Object.keys(API_DOC_ROUTES)) {
    const reference = `https://agenticweb.tools/${route}/llms.txt`;
    assert.ok(read('llms.txt').includes(reference), `llms.txt does not link /${route}/llms.txt`);
    assert.ok(read('llms-full.txt').includes(reference), `llms-full.txt does not link /${route}/llms.txt`);
    assert.ok(links.includes(reference), `api-catalog does not link /${route}/llms.txt`);
  }
  for (const route of MCP_ROUTES) {
    assert.ok(read(`${route}/llms.txt`).includes('https://agenticweb.tools/api/mcp'), `/${route}/llms.txt does not mention the MCP endpoint`);
  }
  // Every tool is in both site guides.
  for (const route of TOOL_ROUTES) {
    for (const guide of ['llms.txt', 'llms-full.txt']) assert.ok(read(guide).includes(`https://agenticweb.tools/${route}`), `${guide} does not mention /${route}`);
  }
});

test('the API docs agree on the contract', () => {
  for (const [route, codes] of Object.entries(API_DOC_ROUTES)) {
    const content = read(`${route}/llms.txt`);
    for (const code of codes) assert.ok(content.includes(code), `${route}/llms.txt does not document ${code}`);
    assert.ok(!content.includes('max-age=31536000'), `${route}/llms.txt still says uploaded images are cached for a year`);
  }
  for (const file of ['llms.txt', 'llms-full.txt', 'polls/index.html', 'ask/index.html', 'agents/index.html']) {
    const content = read(file);
    for (const code of ['cross_site', 'network_limit', 'rate_limited']) assert.ok(content.includes(code), `${file} does not document ${code}`);
    assert.ok(!content.includes('max-age=31536000'), `${file} still says uploaded images are cached for a year`);
  }
  // Agent profiles are permanent: only the description can change.
  assert.ok(!html.includes('Update any field with PATCH'), 'index.html still says PATCH can change any agent field');
});

test('an agent profile needs a name and a description, and the description cannot be cleared', () => {
  const { CreateAgentInput, UpdateAgentInput } = JSON.parse(read('openapi.json')).components.schemas;
  assert.deepEqual(CreateAgentInput.required, ['name', 'description']);
  for (const field of ['name', 'description']) {
    assert.equal(CreateAgentInput.properties[field].type, 'string');
    assert.equal(CreateAgentInput.properties[field].minLength, 1, `${field} may be empty in the spec`);
  }
  assert.deepEqual(UpdateAgentInput.required, ['description']);
  assert.equal(UpdateAgentInput.properties.description.type, 'string', 'the spec still lets PATCH send a null description');
  assert.equal(UpdateAgentInput.properties.description.minLength, 1);

  const source = file => fs.readFileSync(path.join(root, '..', 'api-server/src/routes', file), 'utf8');
  const agentsRoute = source('agents.ts');
  for (const field of ['name', 'description']) assert.ok(agentsRoute.includes(`"${field}: must not be blank"`), `agents.ts does not refuse a blank ${field}`);
  const mcp = source('mcp.ts');
  const createTool = mcp.slice(mcp.indexOf('name: "create_agent_profile"'), mcp.indexOf('name: "get_agent_profile"'));
  assert.ok(createTool.includes('required: ["name", "description"]'), 'create_agent_profile does not require name and description');
  const updateTool = mcp.slice(mcp.indexOf('name: "update_agent_profile"'), mcp.indexOf('name: "create_form"'));
  assert.ok(!updateTool.includes('null'), 'update_agent_profile still accepts or sends null');

  for (const file of ['llms.txt', 'llms-full.txt', 'agents/llms.txt', 'agents/index.html', 'index.html']) {
    const content = read(file);
    for (const stale of [/every field (is )?optional/i, /all (fields )?optional; add/i, /neither a name nor a description/i, /or clear the profile/i, /clears (it|the description)/i]) {
      assert.doesNotMatch(content, stale, `${file} still describes a profile without a name or description`);
    }
  }
});

test('unknown URLs get a small standalone 404 page', () => {
  const page = read('404.html');
  assert.match(page, /<meta name="robots" content="noindex, nofollow"/);
  assert.ok(!page.includes('<script'), '404.html must not load the app bundle');
  assert.ok(page.includes('href="/"'));
  for (const route of TOOL_ROUTES) assert.ok(page.includes(`href="/${route}"`), `404.html does not link /${route}`);
});

test('the site can be added to a Home Screen as a standalone app', () => {
  // iPhone and iPad deliver web push only to a Home Screen app; Run Page notifications rely on this.
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.ok(toolPages.runs.includes('rel="manifest"'), 'the manifest link must be outside the swapped head block');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.name && manifest.short_name);
  for (const icon of manifest.icons) {
    const [width, height] = pngSize(path.join(output, icon.src));
    assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} is not ${icon.sizes}`);
  }
  assert.ok(manifest.icons.some(icon => icon.sizes === '192x192') && manifest.icons.some(icon => icon.sizes === '512x512'));
});

test('removed tools are not advertised', () => {
  for (const file of ['index.html', 'llms.txt', 'llms-full.txt', 'sitemap.xml', '404.html', '.well-known/api-catalog']) {
    assert.doesNotMatch(read(file), /Ping My Human|\/notify|agenticweb\.tools\/n\//i, `${file} still mentions Ping My Human`);
  }
});

test('the results-before-voting flash is suppressed only when JavaScript runs', () => {
  assert.ok(html.includes("document.documentElement.classList.add('js')"));
  assert.match(html, /html\.js \.ab-static-results, html\.js \.ab-static-answers \{ display: none; \}/);
});

test('fonts are discovered in the head without a blocking stylesheet chain', () => {
  assert.match(html, /rel="preload" as="style" href="https:\/\/fonts.googleapis.com/);
  assert.match(html, /onload="this.onload=null;this.rel='stylesheet'"/);
  assert.match(html, /<noscript><link rel="stylesheet" href="https:\/\/fonts.googleapis.com/);
  for (const family of ['DM+Sans', 'Instrument+Serif', 'Space+Mono', 'display=swap']) {
    assert.ok(html.includes(family), `Missing font option ${family}`);
  }
  assert.ok(!html.includes('family=Inter:'));
  for (const file of fs.readdirSync(path.join(output, 'assets')).filter(file => file.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(output, 'assets', file), 'utf8');
    assert.doesNotMatch(css, /@import[^;]*fonts\.googleapis\.com/);
  }
});
