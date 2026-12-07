// Renders the share images for the tool pages from og.html with headless Chrome.
//   node scripts/og/generate.mjs            all tools listed below
//   node scripts/og/generate.mjs forms      one tool
// Chrome is looked up in the usual places; set CHROME=/path/to/chrome to override. The template loads its fonts
// from Google Fonts, so render with a network connection (offline it falls back to system fonts).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLS = ['forms', 'runs', 'dice', 'bids', 'capsule', 'check', 'markdown', 'feedback'];
const here = fileURLToPath(new URL('.', import.meta.url));
const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const chrome = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/repl/tools/bin/chromium',
].find(candidate => candidate && existsSync(candidate));
if (!chrome) throw new Error('Chrome was not found. Set CHROME to its path.');

for (const tool of process.argv.length > 2 ? process.argv.slice(2) : TOOLS) {
  const out = `${publicDir}og-${tool}.png`;
  execFileSync(chrome, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--window-size=1200,630', '--virtual-time-budget=6000', `--screenshot=${out}`,
    `${pathToFileURL(`${here}og.html`).href}?tool=${tool}`,
  ], { stdio: 'ignore' });
  console.log(`og-${tool}.png`);
}
