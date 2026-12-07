const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The FAQ at the bottom of each tool page (src/site/ToolFaq.tsx) shows the questions from src/site/faqs.json. Search
// engines read the same questions from the FAQPage structured data in seo/<route>.html, and they expect it to match
// what is on the page, so the two must stay identical.
const root = path.join(__dirname, '..');
const faqs = JSON.parse(fs.readFileSync(path.join(root, 'src/site/faqs.json'), 'utf8'));

function structuredFaq(route) {
  const html = fs.readFileSync(path.join(root, 'seo', `${route}.html`), 'utf8');
  for (const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const data = JSON.parse(match[1]);
    const page = (data['@graph'] ?? [data]).find(entry => entry['@type'] === 'FAQPage');
    if (page) return page.mainEntity.map(entry => ({ q: entry.name, a: entry.acceptedAnswer.text }));
  }
  return null;
}

test('every tool page FAQ matches the FAQPage structured data of its static page', () => {
  for (const route of Object.keys(faqs)) {
    assert.deepEqual(faqs[route], structuredFaq(route), `src/site/faqs.json "${route}" differs from seo/${route}.html`);
  }
  for (const file of fs.readdirSync(path.join(root, 'seo'))) {
    const route = file.replace(/\.html$/, '');
    if (structuredFaq(route)) assert.ok(route in faqs, `seo/${file} has an FAQ that src/site/faqs.json lacks`);
  }
});

test('the tool pages with a page of their own end with the shared FAQ', () => {
  const pages = {
    polls: 'src/polls/PollsHome.tsx', ask: 'src/questions/AskHome.tsx', agents: 'src/agents/AgentsHome.tsx', forms: 'src/forms/FormsHome.tsx',
    runs: 'src/runs/RunsHome.tsx', check: 'src/checker/CheckerHome.tsx', markdown: 'src/markdown/MarkdownTool.tsx', feedback: 'src/feedback/FeedbackTool.tsx',
    dice: 'src/rolls/RollsHome.tsx',
    bids: 'src/bids/BidsHome.tsx',
    capsule: 'src/capsules/CapsuleHome.tsx',
  };
  for (const [route, file] of Object.entries(pages)) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), new RegExp(`<ToolFaq route="${route}"`), file);
  }
});
