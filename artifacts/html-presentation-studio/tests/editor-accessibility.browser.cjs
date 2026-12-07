// Run against the managed preview: node tests/editor-accessibility.browser.cjs [URL]
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

async function main() {
  const profile = await mkdtemp(path.join(tmpdir(), 'editor-a11y-'));
  const chrome = spawn('/repl/tools/bin/chromium', [
    '--headless', '--no-sandbox', '--disable-gpu',
    '--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ]);
  let socket;
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let output = '';
      chrome.stderr.on('data', data => {
        output += data;
        const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) resolve(match[1]);
      });
      chrome.once('error', reject);
      chrome.once('exit', code => reject(new Error(`Chromium exited: ${code}`)));
    });
    const port = new URL(endpoint).port;
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    let id = 0;
    const pending = new Map();
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback.reject(new Error(JSON.stringify(message.error)));
      else callback.resolve(message.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + JSON.stringify(result.exceptionDetails.exception));
      return result.result.value;
    };
    const wait = async expression => {
      for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`Timed out: ${expression}`);
    };
    const click = async testId => {
      await wait(`!!document.querySelector('[data-testid="${testId}"]')`);
      await evaluate(`document.querySelector('[data-testid="${testId}"]').click()`);
    };
    const key = async key => {
      const code = { Enter: 13, Tab: 9, Escape: 27, Home: 36, End: 35, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' ? '\r' : undefined });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
    };
    const focus = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await send('Page.navigate', { url: process.argv[2] || 'http://localhost:80/' });
    await send('Page.bringToFront');
    await click('button-open-human-tools');
    await focus('[data-testid="button-open-import"]');
    await key('Enter');
    await wait(`!!document.querySelector('[aria-label="Import options"]')`);
    await key('Tab');
    assert.equal(await evaluate(`document.activeElement.dataset.testid`), 'button-import-html');
    assert.equal(await evaluate(`document.querySelector('[aria-label="Import options"]').getAttribute('role')`), 'group');
    await key('Escape');
    await evaluate(`(() => {
      const files = new DataTransfer();
      files.items.add(new File(['<html><body><section><h1>Keyboard test</h1><div><img src="sample.svg" style="width:200px;height:100px;object-fit:cover;object-position:50% 50%" alt="Test image"></div></section></body></html>'], 'test.html', {type:'text/html'}));
      files.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100" fill="red"/></svg>'], 'sample.svg', {type:'image/svg+xml'}));
      const input = document.querySelector('[data-testid="input-html-files"]');
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await wait(`!document.querySelector('[data-testid="button-open-insert"]').disabled`);
    await focus('[data-testid="button-open-insert"]');
    await key('Enter');
    await wait(`!!document.querySelector('[aria-label="Insert options"]')`);
    assert.equal(await evaluate(`document.querySelector('[aria-label="Insert options"]').getAttribute('role')`), 'group');
    await key('Tab');
    assert.equal(await evaluate(`document.activeElement.dataset.testid`), 'button-add-text');
    await key('Escape');
    await click('button-design-tools');
    await click('tab-design-arrange');
    await wait(`!!document.querySelector('[aria-label="Slide layers"] [role="listitem"]')`);
    assert.equal(await evaluate(`document.querySelector('[aria-label="Slide layers"]').getAttribute('role')`), 'list');
    assert.equal(await evaluate(`document.querySelectorAll('[role="tree"],[role="menu"]').length`), 0);
    await evaluate(`Array.from(document.querySelectorAll('.dc-layer-select')).find(button => button.textContent.includes('img')).click()`);
    await click('tab-design-media');
    const x = '[data-testid="input-crop-position-x"]';
    const y = '[data-testid="input-crop-position-y"]';
    await wait(`!!document.querySelector('${x}')`);
    await focus(x);
    await key('ArrowRight');
    await wait(`document.querySelector('${x}').value === '51'`);
    await key('Home');
    await wait(`document.querySelector('${x}').value === '0'`);
    await key('ArrowLeft');
    assert.equal(await evaluate(`document.querySelector('${x}').value`), '0');
    await key('End');
    await wait(`document.querySelector('${x}').value === '100'`);
    await key('ArrowRight');
    assert.equal(await evaluate(`document.querySelector('${x}').value`), '100');
    await focus(y);
    await key('ArrowDown');
    await wait(`document.querySelector('${y}').value === '49'`);
    const ax = await send('Accessibility.getFullAXTree');
    for (const name of ['Horizontal crop position', 'Vertical crop position']) {
      assert(ax.nodes.some(node => node.role?.value === 'slider' && node.name?.value === name), name);
    }
    await click('tab-design-arrange');
    await evaluate(`Array.from(document.querySelectorAll('.dc-layer-select')).find(button => button.textContent.includes('h1')).click()`);
    await evaluate(`Array.from(document.querySelectorAll('.dc-layer-select')).find(button => button.textContent.includes('img')).click()`);
    await click('tab-design-media');
    await wait(`document.querySelector('${x}')?.value === '100' && document.querySelector('${y}')?.value === '49'`);
    await click('tab-design-arrange');
    await evaluate(`document.querySelector('.dc-layer.is-selected button[aria-label^="Lock"]').click()`);
    await click('tab-design-media');
    await wait(`document.querySelector('${x}')?.disabled && document.querySelector('${y}')?.disabled`);
    console.log('PASS: dropdown keyboard access, layer list semantics, named crop sliders, arrow keys, bounds, saved positions, and locked images');
  } finally {
    socket?.close();
    chrome.kill();
    await once(chrome, 'exit');
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
