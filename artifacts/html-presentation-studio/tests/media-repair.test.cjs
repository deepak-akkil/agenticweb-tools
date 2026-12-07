const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const modules = new Map();
function load(file) {
  file = path.resolve(__dirname, '../src/studio', file);
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name),
    module, module.exports,
  );
  return module.exports;
}

const { collectMissingImages, repairImageReferences, repairImageReferencesBatch, renameImageAsset, addMissingImage } = load('mediaRepair.ts');
const makeFile = (path, text, type = 'text/html') => ({ path, text, blob: new Blob([text ?? ''], { type }) });
const imageFile = path => ({ path, blob: new Blob(['image'], { type: 'image/png' }) });
const expected = (files, path) => files[path].text;

test('collect resolves nested/root/encoded paths and scans HTML, srcset, SVG, and CSS resources', () => {
  const files = {
    'deck/index.html': makeFile('deck/index.html', `
      <img src="../media/missing%20photo.png?size=large#view">
      <picture><source srcset="data:image/png;base64,AA== 1x, /media/second.png 2x, ../media/missing%20photo.png 3x"><img src="data:image/gif;base64,AA=="></picture>
      <svg><image xlink:href="../media/icon.svg#shape"></image><use href="#local-symbol"></use></svg>
      <div style="background-image:url('../media/inline.png?x=1#crop')"></div>
      <img src="https://images.example/image.png"><img src="//images.example/remote.png">
      <img src="blob:local-image"><img src="#fragment">
      <script>const note = '<img src=\"not-an-asset.png\">';</script>`),
    'deck/styles/main.css': makeFile('deck/styles/main.css', `
      .hero { background: url("../../media/css%20missing.webp?fit=cover#hero") center; }
      .icon { mask-image: url(data:image/svg+xml,%3Csvg%3E); }
      @font-face { src: url("../fonts/site.woff2"); }`, 'text/css'),
    'media/present.png': imageFile('media/present.png'),
  };
  const missing = collectMissingImages(files);
  assert.deepEqual(missing.map(item => item.expectedPath), [
    'media/css missing.webp',
    'media/icon.svg',
    'media/inline.png',
    'media/missing photo.png',
    'media/second.png',
  ]);
  const main = missing.find(item => item.expectedPath === 'media/missing photo.png');
  assert.equal(main.occurrenceCount, 2);
  assert.deepEqual(main.sources, [{ path: 'deck/index.html' }]);
  assert.equal(missing.find(item => item.expectedPath === 'media/css missing.webp').sources[0].path, 'deck/styles/main.css');
});

test('repair updates only resource URLs and retains query/fragment and source-relative paths', () => {
  const files = {
    'decks/main.html': makeFile('decks/main.html', `
      <img src="../missing%20image.png?width=300#cover">
      <p>missing image.png</p><script>const label = "missing image.png";</script>`),
    'decks/css/site.css': makeFile('decks/css/site.css', '.a{background:url("../../missing%20image.png?x=1#tile")} .b{color:red}', 'text/css'),
    'assets/final image.png': imageFile('assets/final image.png'),
  };
  const next = repairImageReferences(files, 'missing image.png', 'assets/final image.png');
  assert.match(expected(next, 'decks/main.html'), /src="\.\.\/assets\/final%20image\.png\?width=300#cover"/);
  assert.match(expected(next, 'decks/main.html'), /<p>missing image\.png<\/p>/);
  assert.match(expected(next, 'decks/main.html'), /const label = "missing image\.png"/);
  assert.match(expected(next, 'decks/css/site.css'), /url\("\.\.\/\.\.\/assets\/final%20image\.png\?x=1#tile"\)/);
  assert.equal(files['decks/main.html'].text.includes('final%20image'), false);
});

test('repair rewrites only matching srcset and CSS URLs while preserving descriptors, suffixes, and unrelated sources', () => {
  const files = {
    'deck/slides/one.html': makeFile('deck/slides/one.html', `
      <picture><img srcset="../assets/missing%20photo.png?size=2#wide 2x, https://cdn.example/other.png 1x, data:image/png;base64,AA== 3x"></picture>
      <div style="background:url('../assets/missing%20photo.png?fit=cover#inline')"></div>
      <style>.shape{background-image:url("../assets/missing%20photo.png?crop=1#shape")}</style>
      <p>missing photo.png</p>`),
    'media/final image.png': imageFile('media/final image.png'),
  };
  const next = repairImageReferences(files, 'deck/assets/missing photo.png', 'media/final image.png');
  const html = expected(next, 'deck/slides/one.html');
  assert.match(html, /srcset="\.\.\/\.\.\/media\/final%20image\.png\?size=2#wide 2x, https:\/\/cdn\.example\/other\.png 1x, data:image\/png;base64,AA== 3x"/);
  assert.match(html, /url\('\.\.\/\.\.\/media\/final%20image\.png\?fit=cover#inline'\)/);
  assert.match(html, /url\("\.\.\/\.\.\/media\/final%20image\.png\?crop=1#shape"\)/);
  assert.match(html, /<p>missing photo\.png<\/p>/);
  assert.equal(files['deck/slides/one.html'].text.includes('final%20image'), false);
});

test('batch repair applies cascading original-to-current paths atomically across src, srcset, and CSS', () => {
  const originalHtml = `
    <img id="first" src="../assets/a.png?src=1#a">
    <img id="second" src="../assets/b.png?src=2#b">
    <img srcset="../assets/a.png?set=1#a 1x, ../assets/b.png?set=2#b 2x, https://cdn.example/x.png 3x">
    <div style="background:url('../assets/a.png?inline=1#a');mask-image:url('../assets/b.png?inline=2#b')"></div>
    <style>.a{background:url("../assets/a.png?css=1#a")}.b{mask-image:url("../assets/b.png?css=2#b")}</style>
    <p>../assets/a.png ../assets/b.png</p>
    <script>const literal = "../assets/a.png ../assets/b.png";</script>`;
  const files = {
    'deck/slide.html': makeFile('deck/slide.html', originalHtml),
    'assets/b.png': imageFile('assets/b.png'),
    'assets/c.png': imageFile('assets/c.png'),
  };
  const next = repairImageReferencesBatch(files, {
    'assets/a.png': 'assets/b.png',
    'assets/b.png': 'assets/c.png',
  });
  const html = expected(next, 'deck/slide.html');
  assert.match(html, /id="first" src="\.\.\/assets\/b\.png\?src=1#a"/);
  assert.match(html, /id="second" src="\.\.\/assets\/c\.png\?src=2#b"/);
  assert.match(html, /srcset="\.\.\/assets\/b\.png\?set=1#a 1x, \.\.\/assets\/c\.png\?set=2#b 2x, https:\/\/cdn\.example\/x\.png 3x"/);
  assert.match(html, /background:url\('\.\.\/assets\/b\.png\?inline=1#a'\);mask-image:url\('\.\.\/assets\/c\.png\?inline=2#b'\)/);
  assert.match(html, /background:url\("\.\.\/assets\/b\.png\?css=1#a"\)\}\.b\{mask-image:url\("\.\.\/assets\/c\.png\?css=2#b"\)/);
  assert.match(html, /<p>\.\.\/assets\/a\.png \.\.\/assets\/b\.png<\/p>/);
  assert.match(html, /const literal = "\.\.\/assets\/a\.png \.\.\/assets\/b\.png"/);
  assert.equal(files['deck/slide.html'].text, originalHtml, 'the cached source fragment is not mutated');
});

test('batch repair supports filename swaps and validates every target before rewriting', () => {
  const files = {
    'deck/slide.html': makeFile('deck/slide.html', '<img src="../assets/a.png"><img src="../assets/b.png">'),
    'assets/a.png': imageFile('assets/a.png'),
    'assets/b.png': imageFile('assets/b.png'),
  };
  const next = repairImageReferencesBatch(files, {
    'assets/a.png': 'assets/b.png',
    'assets/b.png': 'assets/a.png',
  });
  assert.match(expected(next, 'deck/slide.html'), /src="\.\.\/assets\/b\.png"><img src="\.\.\/assets\/a\.png"/);
  assert.equal(files['deck/slide.html'].text, '<img src="../assets/a.png"><img src="../assets/b.png">');
  assert.throws(() => repairImageReferencesBatch(files, {
    'assets/a.png': 'assets/b.png',
    'assets/b.png': 'assets/not-found.png',
  }), /does not exist/);
  assert.equal(files['deck/slide.html'].text, '<img src="../assets/a.png"><img src="../assets/b.png">',
    'invalid batch targets do not mutate source files');
});

test('renaming an uploaded image changes matching HTML/CSS references but not other text or new expected paths', () => {
  const files = {
    'slides/one.html': makeFile('slides/one.html', `
      <img src="../uploads/img.png?size=2#top"><img src="/uploads/img.png">
      <img src="../slides/diagram.png"><p>img.png</p>
      <script>const title = "img.png";</script>`),
    'styles/theme.css': makeFile('styles/theme.css', '.hero{background:url("../uploads/img.png#bg")}', 'text/css'),
    'uploads/img.png': imageFile('uploads/img.png'),
  };
  const next = renameImageAsset(files, 'uploads/img.png', 'slides/diagram.png');
  assert.equal(next['uploads/img.png'], undefined);
  assert.equal(next['slides/diagram.png'].blob, files['uploads/img.png'].blob);
  assert.match(expected(next, 'slides/one.html'), /src="\.\/diagram\.png\?size=2#top"/);
  assert.match(expected(next, 'slides/one.html'), /src="\/slides\/diagram\.png"/);
  assert.match(expected(next, 'slides/one.html'), /<p>img\.png<\/p>/);
  assert.match(expected(next, 'slides/one.html'), /const title = "img\.png"/);
  assert.match(expected(next, 'styles/theme.css'), /url\("\.\.\/slides\/diagram\.png#bg"\)/);
  assert.equal((expected(next, 'slides/one.html').match(/diagram\.png/g) || []).length, 3);
});

test('root-level relative paths stay inside the project and non-resource anchor text is untouched', () => {
  const files = {
    'index.html': makeFile('index.html', '<img src="old.png"><a href="old.png">Image link label</a>'),
    'old.png': imageFile('old.png'),
  };
  const next = renameImageAsset(files, 'old.png', 'new.png');
  assert.equal(expected(next, 'index.html'), '<img src="./new.png"><a href="old.png">Image link label</a>');
});

test('embedded slide references repair without changing the outer wrapper or slide metadata', () => {
  const content = '<section><img src="../missing.png?scale=2#slide"></section>';
  const title = 'First slide title';
  const wrapper = `<!doctype html><script>const slides = [{ title: ${JSON.stringify(title)}, html: ${JSON.stringify(content)} }]; iframe.srcdoc=slides[0].html;</script>`;
  const before = wrapper.slice(0, wrapper.indexOf('const slides'));
  const after = wrapper.slice(wrapper.indexOf(']; iframe.srcdoc'));
  const files = { 'project/deck.html': makeFile('project/deck.html', wrapper), 'images/ready.png': imageFile('images/ready.png') };
  const next = repairImageReferences(files, 'missing.png', 'images/ready.png');
  const updated = expected(next, 'project/deck.html');
  assert.ok(updated.startsWith(before));
  assert.ok(updated.endsWith(after));
  assert.match(updated, /First slide title/);
  assert.match(updated, /src=\\?"\.\.\/images\/ready\.png\?scale=2#slide/);
});

test('unsafe paths, collisions, external paths, and invalid uploads fail without mutating files', () => {
  const files = { 'img.png': imageFile('img.png'), 'other.png': imageFile('other.png') };
  const beforeKeys = Object.keys(files);
  for (const target of ['../outside.png', '/root.png', 'https://example.com/x.png', '']) {
    assert.throws(() => renameImageAsset(files, 'img.png', target), /path|URL|traverse/i);
  }
  assert.throws(() => renameImageAsset(files, 'img.png', 'other.png'), /already exists/);
  assert.throws(() => addMissingImage(files, 'img.png', { name: 'new.png', type: 'image/png' }), /already exists/);
  assert.throws(() => addMissingImage(files, '../outside.png', { name: 'new.png', type: 'image/png' }), /traverse/);
  assert.throws(() => repairImageReferences(files, 'missing.png', 'https://example.com/x.png'), /URL|rooted/);
  assert.deepEqual(Object.keys(files), beforeKeys);
  assert.ok(files['img.png']);
  assert.ok(files['other.png']);
});

test('a missing image upload is stored at its expected project-relative path', () => {
  const upload = { name: 'photo.png', type: 'image/png', bytes: 'image contents' };
  const files = addMissingImage({}, 'assets/expected photo.png', upload);
  assert.equal(files['assets/expected photo.png'].path, 'assets/expected photo.png');
  assert.equal(files['assets/expected photo.png'].blob, upload);
});
