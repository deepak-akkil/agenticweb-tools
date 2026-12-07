import { build } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const configFile = `${root}vite.config.ts`;

await build({ configFile });
await build({
  configFile,
  build: {
    ssr: `${root}src/entry-server.tsx`,
    outDir: `${root}dist/prerender`,
    emptyOutDir: true,
  },
});

// A file URL, not a bare path: Node's ESM loader rejects Windows drive paths (C:\...) in import().
const { renderLanding } = await import(pathToFileURL(`${root}dist/prerender/entry-server.js`).href);
const htmlPath = `${root}dist/public/index.html`;
const html = await readFile(htmlPath, 'utf8');
const marker = '<!--public-landing-->';
if (!html.includes(marker)) throw new Error('Public landing prerender marker is missing');
await writeFile(htmlPath, html.replace(marker, () => renderLanding()));
