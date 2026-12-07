const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Loads a TypeScript source from the API server, following its relative imports, without a build step.
const loaded = new Map();
function load(file) {
  const full = path.resolve(file);
  if (loaded.has(full)) return loaded.get(full).exports;
  const mod = { exports: {} };
  loaded.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = id => (id.startsWith('.') ? load(path.resolve(path.dirname(full), `${id}.ts`)) : require(id));
  new Function('module', 'exports', 'require', output)(mod, mod.exports, localRequire);
  return mod.exports;
}
const dir = path.join(__dirname, '../../api-server/src/lib/siteCheck');
const { parseDom, walk, attr } = load(path.join(dir, 'dom.ts'));
const { roleOf, accessibleName, buildActionability, OFFENDER_FIX, STATIC_TREE_NOTE } = load(path.join(dir, 'a11y.ts'));

const first = (html, tag) => { let found = null; walk(parseDom(html).root, node => { if (!found && (!tag || node.tag === tag)) found = node; }); return found; };
const role = (html, tag) => roleOf(first(html, tag));
/** The name of the element with id="x" in a fragment, with the id and label maps built the way the module builds them. */
function nameOf(html) {
  const dom = parseDom(html);
  const ids = new Map();
  const labels = new Map();
  walk(dom.root, node => {
    if (attr(node, 'id') && !ids.has(attr(node, 'id'))) ids.set(attr(node, 'id'), node);
    if (node.tag === 'label' && attr(node, 'for')) labels.set(attr(node, 'for'), node);
  });
  const target = ids.get('x');
  return accessibleName(target, roleOf(target), ids, labels);
}
const tree = (html, url = 'https://shop.example.com/page', visibleChars = 5000) => buildActionability(html, parseDom(html), url, visibleChars);
const kinds = result => result.offenders.map(offender => offender.kind);
const lines = result => result.outline.map(line => `${'  '.repeat(line.depth)}${line.role}${line.name === null ? '' : `: ${line.name}`}`);

test('roles come from the element, and an explicit role attribute wins', () => {
  const cases = [
    ['<a href="/x">x</a>', 'link'], ['<a>x</a>', null], ['<a name="anchor">x</a>', null], ['<button>x</button>', 'button'], ['<summary>x</summary>', 'button'],
    ['<input>', 'textbox'], ['<input type="text">', 'textbox'], ['<input type="EMAIL">', 'textbox'], ['<input type="password">', 'textbox'], ['<input type="search">', 'searchbox'],
    ['<input type="checkbox">', 'checkbox'], ['<input type="radio">', 'radio'], ['<input type="range">', 'slider'], ['<input type="number">', 'spinbutton'],
    ['<input type="submit">', 'button'], ['<input type="image" src="a.png">', 'button'], ['<input type="file">', 'button'], ['<input type="hidden">', null], ['<input type="made-up">', 'textbox'],
    ['<select><option>a</option></select>', 'combobox'], ['<select multiple></select>', 'listbox'], ['<select size="4"></select>', 'listbox'], ['<textarea></textarea>', 'textbox'],
    ['<img src="a.png" alt="A cat">', 'image'], ['<img src="a.png">', 'image'], ['<img src="a.png" alt="">', null],
    ['<h1>x</h1>', 'heading'], ['<h6>x</h6>', 'heading'], ['<nav></nav>', 'navigation'], ['<main></main>', 'main'], ['<aside></aside>', 'complementary'], ['<search></search>', 'search'],
    ['<dialog></dialog>', 'dialog'], ['<iframe src="x"></iframe>', 'iframe'], ['<canvas></canvas>', 'canvas'],
    ['<form></form>', null], ['<form aria-label="Sign up"></form>', 'form'], ['<section></section>', null], ['<section aria-labelledby="t"></section>', 'region'],
    ['<div></div>', null], ['<span>x</span>', null], ['<p>x</p>', null],
    // The role attribute
    ['<div role="button">x</div>', 'button'], ['<a role="button">x</a>', 'button'], ['<span role="link">x</span>', 'link'], ['<div role="Navigation"></div>', 'navigation'],
    ['<div role="img" aria-label="Chart"></div>', 'image'], ['<ul role="tablist"></ul>', 'tablist'], ['<li role="tab">x</li>', 'tab'], ['<div role="switch"></div>', 'switch'],
    ['<button role="presentation">x</button>', null], ['<img role="none" src="a.png" alt="x">', null], ['<button role="made-up">x</button>', 'button'], ['<div role="button link">x</div>', 'button'],
  ];
  for (const [html, expected] of cases) assert.equal(role(html), expected, html);
  // header and footer are page landmarks only at page level.
  assert.equal(role('<body><header>x</header></body>', 'header'), 'banner');
  assert.equal(role('<body><div><footer>x</footer></div></body>', 'footer'), 'contentinfo');
  for (const parent of ['article', 'section', 'main', 'nav', 'aside']) {
    assert.equal(role(`<${parent}><header>x</header></${parent}>`, 'header'), null, parent);
    assert.equal(role(`<${parent}><div><footer>x</footer></div></${parent}>`, 'footer'), null, parent);
  }
});

test('names follow the documented order: labelledby, aria-label, label, alt, content, value, title, placeholder', () => {
  const cases = [
    // 1. aria-labelledby beats everything, and joins several targets
    ['<span id="a">Billing</span><span id="b">address</span><input id="x" aria-labelledby="a b" aria-label="ignored" placeholder="ignored">', 'Billing address', 'labelledby'],
    ['<input id="x" aria-labelledby="missing" aria-label="Fallback">', 'Fallback', 'aria-label'],
    // 2. aria-label
    ['<button id="x" aria-label="Close dialog"><svg></svg></button>', 'Close dialog', 'aria-label'],
    ['<a id="x" href="/" aria-label="Home">Start</a>', 'Home', 'aria-label'],
    ['<button id="x" aria-label="   ">Send</button>', 'Send', 'content'],
    // 3. labels for fields
    ['<label for="x">Email address</label><input id="x" placeholder="you@example.com">', 'Email address', 'label'],
    ['<label>Phone <input id="x" type="tel"></label>', 'Phone', 'label'],
    ['<label><span>Country</span><select id="x"><option>Finland</option><option>Sweden</option></select></label>', 'Country', 'label'],
    ['<label>Notes<textarea id="x">prefilled text</textarea></label>', 'Notes', 'label'],
    ['<label for="x"><img src="mail.png" alt="Email"></label><input id="x">', 'Email', 'label'],
    ['<label for="other">Wrong one</label><input id="x" title="Search the site">', 'Search the site', 'title'],
    // input buttons
    ['<input id="x" type="submit" value="Place order">', 'Place order', 'value'],
    ['<input id="x" type="submit">', 'Submit', 'default'], ['<input id="x" type="reset">', 'Reset', 'default'],
    ['<input id="x" type="button" value="">', null],
    ['<input id="x" type="image" src="go.png" alt="Search">', 'Search', 'alt'],
    ['<input id="x" type="image" src="go.png">', null],
    // images
    ['<img id="x" src="a.png" alt="A blue widget">', 'A blue widget', 'alt'],
    ['<img id="x" src="a.png" title="Widget">', 'Widget', 'title'],
    ['<img id="x" src="a.png">', null],
    // 4. content
    ['<a id="x" href="/p">Read   the\n guide</a>', 'Read the guide', 'content'],
    ['<button id="x"><span>Add</span> <b>to basket</b></button>', 'Add to basket', 'content'],
    ['<a id="x" href="/"><img src="logo.png" alt="Example Shop"></a>', 'Example Shop', 'content'],
    ['<a id="x" href="/"><img src="logo.png" alt=""> Home</a>', 'Home', 'content'],
    ['<button id="x"><svg><title>Search</title><path d="M0 0"/></svg></button>', 'Search', 'content'],
    ['<button id="x"><svg aria-label="Menu"><path d="M0 0"/></svg></button>', 'Menu', 'content'],
    ['<button id="x"><span aria-hidden="true">★</span> Save</button>', 'Save', 'content'],
    ['<button id="x"><span hidden>secret</span><span style="display:none">gone</span>Visible</button>', 'Visible', 'content'],
    ['<h2 id="x">Pricing &amp; plans</h2>', 'Pricing & plans', 'content'],
    ['<div id="x" role="button">Open</div>', 'Open', 'content'],
    ['<a id="x" href="/"><svg><path d="M0 0"/></svg></a>', null],
    ['<button id="x"></button>', null],
    // 5 and 6. the weak fallbacks
    ['<button id="x" title="Close"><i class="icon-x"></i></button>', 'Close', 'title'],
    ['<input id="x" placeholder="Search products">', 'Search products', 'placeholder'],
    ['<input id="x" title="Your email" placeholder="you@example.com">', 'Your email', 'title'],
    ['<button id="x" placeholder="not for buttons"></button>', null],
    ['<input id="x">', null],
  ];
  for (const [html, name, source] of cases) assert.deepEqual(nameOf(html), name === null ? null : { name, source }, html);
  assert.equal(nameOf(`<a id="x" href="/">${'long '.repeat(100)}</a>`).name.length, 80, 'a name is kept short');
});

test('controls are counted, and the headline says how many an agent can name', () => {
  const result = tree(`<body><header><a href="/">Example Shop</a><nav aria-label="Main"><a href="/a">Widgets</a><a href="/b">Gadgets</a></nav></header>
    <main><h1>Blue widgets</h1><h2>Buy</h2><form action="/buy"><label for="q">Quantity</label><input id="q" type="number" required><select aria-label="Colour"><option>Blue</option></select>
    <button type="submit">Add to basket</button></form><a href="/more"><svg><path d="M0 0"/></svg></a><button></button><img src="a.png" alt="A blue widget"></main>
    <footer><a href="/terms">Terms</a></footer></body>`);
  assert.deepEqual(result.counts, { controls: 9, named: 7, unnamed: 2, weakNames: 0, links: 5, buttons: 2, fields: 2, landmarks: 4, headings: 2 });
  assert.equal(result.summary, '7 of 9 controls have a name an agent can use.');
  assert.deepEqual(result.landmarks, { main: true, navigation: true, banner: true, contentinfo: true });
  assert.deepEqual(result.headings, { h1: 1, skippedLevels: 0 });
  assert.deepEqual(result.forms, { forms: 1, fields: 2, unlabelled: 0, missingAutocomplete: 0, withoutSubmit: 0, mistyped: 0, wellTyped: 1 });
  assert.deepEqual(kinds(result), ['unnamed-button', 'icon-button']);
  assert.equal(tree('<body><p>Just text.</p></body>').summary, 'The served HTML has no links, buttons or form fields for an agent to act on.');
});

test('the outline is the tree an agent reads: landmarks, headings and controls, indented, unnamed ones left blank', () => {
  const result = tree(`<body><header><a href="/">Example Shop</a><nav aria-label="Main"><a href="/a">Widgets</a><button aria-label="Open menu"><svg></svg></button></nav></header>
    <main><h1>Blue widgets</h1><p>Text is not in the outline.</p><section aria-label="Reviews"><h2>Reviews</h2><a href="/r/1"></a></section>
    <form aria-label="Order"><label>Email <input type="email" autocomplete="email"></label><input type="checkbox" aria-label="Gift wrap"><button>Buy</button></form>
    <img src="a.png" alt="A blue widget"><img src="deco.png" alt=""><img src="unlabelled.png"></main><aside><h2>Related</h2></aside><footer><a href="/terms">Terms</a></footer></body>`);
  assert.deepEqual(lines(result), [
    'banner',
    '  link: Example Shop',
    '  navigation: Main',
    '    link: Widgets',
    '    button: Open menu',
    'main',
    '  heading 1: Blue widgets',
    '  region: Reviews',
    '    heading 2: Reviews',
    '    link',
    '  form: Order',
    '    textbox: Email',
    '    checkbox: Gift wrap',
    '    button: Buy',
    '  image: A blue widget',
    'complementary',
    '  heading 2: Related',
    'contentinfo',
    '  link: Terms',
  ]);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.outline[9], { depth: 2, role: 'link', name: null }, 'an unnamed control has a null name');
});

test('long runs are folded and the outline is capped, with a flag', () => {
  const menu = tree(`<body><nav>${Array.from({ length: 40 }, (_, index) => `<a href="/p/${index}">Page ${index}</a>`).join('')}</nav><main><h1>Title</h1></main></body>`);
  assert.deepEqual(lines(menu), ['navigation', ...Array.from({ length: 6 }, (_, index) => `  link: Page ${index}`), '  more: 34 more: link', 'main', '  heading 1: Title']);
  assert.equal(menu.truncated, true);
  assert.equal(menu.counts.links, 40, 'the counts are of the whole page, not of the outline');
  const huge = tree(`<body>${Array.from({ length: 200 }, (_, index) => `<section aria-label="Part ${index}"><h2>Heading ${index}</h2><a href="/${index}">Link ${index}</a></section>`).join('')}</body>`);
  assert.ok(huge.outline.length <= 60, `outline of ${huge.outline.length} lines`);
  assert.equal(huge.truncated, true);
  assert.equal(huge.counts.landmarks, 200);
});

test('what is hidden from assistive technology is not in the tree', () => {
  const result = tree(`<body><a href="/seen">Seen</a><div hidden><a href="/h1">Hidden attr</a></div><div aria-hidden="true"><button>Aria hidden</button></div>
    <div style="display:none"><input aria-label="Inline none"></div><input type="hidden" name="csrf"><template><a href="/t">Template</a></template>
    <noscript><a href="/n">Noscript fallback</a></noscript><script>document.write('<a href="/s">Script</a>')</script></body>`);
  assert.deepEqual(lines(result), ['link: Seen']);
  assert.equal(result.counts.controls, 1);
});

test('unnamed controls are told apart by what they are, because the fix differs', () => {
  const offenders = html => kinds(tree(`<body>${html}</body>`));
  assert.deepEqual(offenders('<a href="/x"></a>'), ['unnamed-link']);
  assert.deepEqual(offenders('<button></button>'), ['unnamed-button']);
  assert.deepEqual(offenders('<div role="button"></div>'), ['unnamed-button']);
  assert.deepEqual(offenders('<button><svg><path d="M0 0"/></svg></button>'), ['icon-button']);
  assert.deepEqual(offenders('<button class="btn"><i class="fa fa-bars"></i></button>'), ['icon-button']);
  assert.deepEqual(offenders('<a href="/cart"><span class="icon-cart"></span></a>'), ['icon-button']);
  assert.deepEqual(offenders('<button>×</button>'), ['icon-button'], 'a single glyph is not a name');
  assert.deepEqual(offenders('<button>☰</button>'), ['icon-button']);
  assert.deepEqual(offenders('<button>OK</button><button>X</button><button>1</button>'), [], 'a letter or a digit is');
  assert.deepEqual(offenders('<a href="/"><img src="logo.png"></a>'), ['image-button']);
  assert.deepEqual(offenders('<button><img src="search.png"></button>'), ['image-button']);
  assert.deepEqual(offenders('<input type="image" src="go.png">'), ['image-button']);
  assert.deepEqual(offenders('<input type="text" name="q">'), ['unlabelled-field']);
  assert.deepEqual(offenders('<select><option>a</option></select><textarea></textarea>'), ['unlabelled-field', 'unlabelled-field']);
  assert.deepEqual(offenders('<a href="/x">Fine</a><button aria-label="Close"><svg></svg></button><a href="/"><img src="l.png" alt="Home"></a>'), []);
  const one = tree('<body><button class="menu-toggle" data-open="false" id="nav-button-with-a-very-long-identifier-indeed" style="color:red;background:blue;border:0;padding:0"><svg></svg></button></body>').offenders[0];
  assert.equal(one.snippet.length, 120, 'the quoted opening tag is cut at 120 characters');
  assert.ok(one.snippet.startsWith('<button class="menu-toggle"'));
  assert.equal(one.fix, OFFENDER_FIX['icon-button']);
});

test('weak names, repeated names and click targets an agent cannot see', () => {
  const weak = tree('<body><input placeholder="Search"><input title="Email"><button title="Close"><svg></svg></button><label>Name <input placeholder="Jane"></label></body>');
  assert.deepEqual(kinds(weak).filter(kind => kind === 'weak-name'), ['weak-name', 'weak-name', 'weak-name']);
  assert.deepEqual([weak.counts.weakNames, weak.counts.unnamed, weak.counts.named], [3, 0, 4], 'weakly named controls still count as named');

  const cards = Array.from({ length: 12 }, (_, index) => `<article><h3>Post ${index}</h3><a href="/posts/${index}">Read more</a></article>`).join('');
  const repeated = tree(`<body>${cards}<a href="/a">About</a><a href="/a">About</a><a href="/a">About</a><button>Add to basket</button><button>Add to basket</button><button>Add to basket</button><button>Add to basket</button><button>Go</button><button>Go</button></body>`);
  assert.deepEqual(repeated.duplicateNames, [{ name: 'Read more', role: 'link', count: 12 }, { name: 'Add to basket', role: 'button', count: 4 }]);
  assert.deepEqual(kinds(repeated), ['duplicate-name', 'duplicate-name']);
  const described = tree(`<body>${Array.from({ length: 5 }, (_, index) => `<h3 id="t${index}">Post ${index}</h3><a href="/posts/${index}" aria-describedby="t${index}">Read more</a>`).join('')}</body>`);
  assert.deepEqual(described.duplicateNames, [], 'a described control has its distinguishing context');
  assert.deepEqual(tree('<body><a href="/1">Read more</a><a href="/2">Read more</a></body>').duplicateNames, [], 'twice is not yet a pattern');

  const fake = tree(`<body><div onclick="go()">Open</div><span tabindex="0">Focusable</span><a onclick="menu()">Menu</a><li tabindex="-1">Not a tab stop</li><div role="button" tabindex="0" onclick="go()">Real role</div>
    <a href="#">Top</a><a href="javascript:void(0)">Run</a><a href="">Empty</a><a href="#section">In-page link</a><label onclick="x()">Label</label><button onclick="go()">Button</button></body>`);
  assert.deepEqual(fake.clickTargets, { fakeButtons: 3, deadLinks: 3 });
  assert.deepEqual(kinds(fake), ['fake-button', 'fake-button', 'fake-button', 'dead-link', 'dead-link', 'dead-link']);
  assert.deepEqual(fake.offenders.slice(0, 3).map(offender => offender.snippet), ['<div onclick="go()">', '<span tabindex="0">', '<a onclick="menu()">']);
});

test('forms: labels, autocomplete, input types and a submit control', () => {
  const good = tree(`<body><form><label>Email <input type="email" name="email" autocomplete="email"></label><label>Phone <input type="tel" name="phone" autocomplete="tel"></label>
    <label>Birthday <input type="date" name="bday" autocomplete="bday"></label><label>Colour <input type="text" name="colour"></label><button>Send</button></form></body>`);
  assert.deepEqual(good.forms, { forms: 1, fields: 4, unlabelled: 0, missingAutocomplete: 0, withoutSubmit: 0, mistyped: 0, wellTyped: 3 });
  assert.deepEqual(kinds(good), []);
  // "Website address" is not a postal address: no autocomplete is asked of a URL field, but a street address still is
  assert.equal(tree('<body><form><label>Website address <input type="url" name="url"></label><button>Check</button></form></body>').forms.missingAutocomplete, 0);
  assert.equal(tree('<body><form><label>Delivery address <input type="text" name="addr"></label><button>Send</button></form></body>').forms.missingAutocomplete, 1);

  const poor = tree(`<body><form><input type="text" name="email" placeholder="Email"><label>Phone number <input name="phone"></label><input type="text" name="first_name"><label>Website <input type="text" name="site"></label>
    <label>Password <input type="password" name="pw"></label><label>Favourite colour <input name="colour"></label><button type="button">Not a submit</button></form>
    <form><label>Search <input type="search" name="q"></label><input type="submit" value="Go"></form><form><input type="hidden" name="token"></form></body>`);
  assert.deepEqual(poor.forms, { forms: 2, fields: 7, unlabelled: 1, missingAutocomplete: 4, withoutSubmit: 1, mistyped: 3, wellTyped: 2 });
  assert.deepEqual([...new Set(kinds(poor))], ['unlabelled-field', 'weak-name', 'missing-autocomplete', 'no-submit', 'wrong-type']);
  assert.equal(poor.offenders.find(offender => offender.kind === 'no-submit').snippet, '<form>');
  // A form with only a button of type=button, an image submit, and an implicit submit
  assert.equal(tree('<body><form><label>A <input name="a"></label><input type="image" src="go.png" alt="Go"></form></body>').forms.withoutSubmit, 0);
  assert.equal(tree('<body><form><label>A <input name="a"></label><button>Implicit submit</button></form></body>').forms.withoutSubmit, 0);
  assert.equal(tree('<body><form><label>A <input name="a"></label><button type="reset">Clear</button></form></body>').forms.withoutSubmit, 1);
  assert.equal(tree('<body><label>Loose field <input name="a"></label></body>').forms.forms, 0, 'a field outside any form is not a form without a submit');
});

test('structure: landmarks, heading levels and a skip link', () => {
  const page = tree(`<body><a href="#content">Skip to content</a><header>Top</header><nav><a href="/">Home</a></nav><main id="content"><h1>One</h1><h2>Two</h2><h4>Four</h4><h2>Two again</h2><h3>Three</h3><h5>Five</h5></main></body>`);
  assert.equal(page.skipLink, true);
  assert.deepEqual(page.landmarks, { main: true, navigation: true, banner: true, contentinfo: false });
  assert.deepEqual(page.headings, { h1: 1, skippedLevels: 2 });
  assert.deepEqual(page.offenders.filter(offender => offender.kind === 'skipped-heading').map(offender => offender.snippet), ['<h4>', '<h5>']);
  assert.deepEqual(tree('<body><h3>Starts low</h3><h3>Same</h3><h2>Up is fine</h2><h1>Up again</h1></body>').headings, { h1: 1, skippedLevels: 0 }, 'only a jump down the levels is a skip');
  assert.equal(tree('<body><a href="/">Home</a><a href="/a">A</a><a href="/b">B</a><a href="#main">Skip to content</a></body>').skipLink, false, 'it has to come first');
  assert.equal(tree('<body><a href="#">Skip to content</a></body>').skipLink, false);
  assert.equal(tree('<body><a href="#main">Jump to main content</a></body>').skipLink, true);
  assert.deepEqual(tree('<body><div role="main">x</div><div role="navigation"></div><div role="banner"></div><div role="contentinfo"></div></body>').landmarks, { main: true, navigation: true, banner: true, contentinfo: true });
  assert.deepEqual(tree('<body><div id="content">x</div></body>').landmarks, { main: false, navigation: false, banner: false, contentinfo: false });
  // A heading wrapped in a link (a card whose title is the link) is still a heading.
  assert.deepEqual(tree('<body><a href="/"><h1>Shop</h1></a><a href="/p"><h2>Product</h2></a></body>').headings, { h1: 1, skippedLevels: 0 });
});

test('barriers: CAPTCHAs, sign-in walls, consent overlays, canvases and foreign frames', () => {
  const none = tree('<body><main><p>Plain page.</p></main></body>').barriers;
  assert.deepEqual(none, { captcha: [], captchaWidget: false, loginWall: false, consent: [], canvases: 0, foreignFrames: 0 });

  assert.deepEqual(tree('<body><script src="https://www.google.com/recaptcha/api.js?render=KEY"></script><p>x</p></body>').barriers.captcha, ['reCAPTCHA']);
  assert.equal(tree('<body><script src="https://www.google.com/recaptcha/api.js"></script></body>').barriers.captchaWidget, false, 'a script alone is not a widget');
  const widget = tree('<body><form><div class="g-recaptcha" data-sitekey="KEY"></div></form><script src="https://www.google.com/recaptcha/api.js"></script></body>');
  assert.deepEqual([widget.barriers.captcha, widget.barriers.captchaWidget], [['reCAPTCHA'], true]);
  assert.ok(kinds(widget).includes('captcha'));
  assert.deepEqual(tree('<body><div class="form h-captcha"></div><script src="https://js.hcaptcha.com/1/api.js"></script></body>').barriers.captcha, ['hCaptcha']);
  assert.deepEqual(tree('<body><div class="cf-turnstile"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></body>').barriers.captcha, ['Cloudflare Turnstile']);
  const framed = tree('<body><iframe src="https://www.google.com/recaptcha/api2/anchor?k=KEY"></iframe></body>').barriers;
  assert.deepEqual([framed.captcha, framed.captchaWidget, framed.foreignFrames], [['reCAPTCHA'], true, 0], 'a CAPTCHA frame is a CAPTCHA, not just a frame');
  const challenge = tree('<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>').barriers;
  assert.deepEqual([challenge.captcha, challenge.captchaWidget], [['Cloudflare challenge'], true]);
  assert.equal(tree('<body><div data-sitekey="abc"></div></body>').barriers.captchaWidget, true);

  const login = '<body><form><label>Email <input type="email" autocomplete="username"></label><label>Password <input type="password" autocomplete="current-password"></label><button>Sign in</button></form></body>';
  assert.equal(tree(login, 'https://shop.example.com/login', 120).barriers.loginWall, true);
  assert.ok(kinds(tree(login, 'https://shop.example.com/login', 120)).includes('login-wall'));
  assert.equal(tree(login, 'https://shop.example.com/', 4000).barriers.loginWall, false, 'a sign-in box on a page full of content is not a wall');
  assert.equal(tree('<body><p>Short page.</p></body>', 'https://shop.example.com/', 12).barriers.loginWall, false);

  assert.deepEqual(tree('<body><script src="https://cdn.cookielaw.org/scripttemplates/otSDKStub.js"></script><script id="Cookiebot" src="https://consent.cookiebot.com/uc.js"></script></body>').barriers.consent, ['OneTrust', 'Cookiebot']);
  assert.deepEqual(tree('<body><script src="https://app.usercentrics.eu/browser-ui/latest/loader.js"></script></body>').barriers.consent, ['Usercentrics']);
  assert.deepEqual(tree('<body><script src="/assets/app.js"></script></body>').barriers.consent, []);

  const opaque = tree(`<body><canvas id="chart"></canvas><canvas></canvas><iframe src="https://www.youtube.com/embed/abc"></iframe><iframe src="//maps.example.org/embed"></iframe>
    <iframe src="/same-site/widget"></iframe><iframe src="https://shop.example.com/own"></iframe><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-1"></iframe><iframe></iframe></body>`).barriers;
  assert.deepEqual([opaque.canvases, opaque.foreignFrames], [2, 2]);
});

test('every kind of offender has a fix, the list is capped, and the limits of a static tree are stated', () => {
  const many = tree(`<body>${'<button></button>'.repeat(40)}${'<a href="#">x</a>'.repeat(40)}${'<input>'.repeat(40)}${'<div onclick="x()">y</div>'.repeat(40)}</body>`);
  assert.equal(many.offenderCount, 160);
  assert.ok(many.offenders.length <= 25);
  assert.deepEqual([...new Set(kinds(many))], ['unnamed-button', 'unlabelled-field', 'fake-button', 'dead-link'], 'capped per kind, so one problem does not hide the others');
  for (const offender of many.offenders) {
    assert.equal(offender.fix, OFFENDER_FIX[offender.kind]);
    assert.ok(offender.snippet.length <= 120);
  }
  for (const fix of Object.values(OFFENDER_FIX)) assert.ok(fix.length > 20);
  assert.match(STATIC_TREE_NOTE, /HTML as served/);
  assert.match(STATIC_TREE_NOTE, /JavaScript creates after load are not in it/);
  const empty = tree('<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/main.js"></script></body></html>');
  assert.deepEqual([empty.counts.controls, empty.outline.length, empty.offenderCount], [0, 0, 0], 'an empty shell has an empty tree');
});
