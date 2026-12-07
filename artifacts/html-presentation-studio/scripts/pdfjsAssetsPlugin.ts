import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin } from 'vite';

// pdf.js fetches some of its parts at run time, by URL, from its worker: the wasm image decoders scanned PDFs need
// (JBIG2, CCITT fax, JPEG 2000), the character maps for CJK text, stand-in files for the 14 standard fonts and a CMYK
// colour profile. They are not part of the JS bundle, so this copies those pdfjs-dist folders to <base>pdfjs/<folder>/
// (dev: served from node_modules; build: emitted as assets). src/pdf/pdfRender.tsx passes the matching URLs to
// getDocument(). Self-hosted on purpose: the PDF tool makes no third-party requests.
const FOLDERS = ['wasm', 'cmaps', 'standard_fonts', 'iccs'];
const TYPES: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.icc': 'application/vnd.iccprofile',
};

export default function pdfjsAssets(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const folders = FOLDERS.filter(folder => { try { return statSync(path.join(root, folder)).isDirectory(); } catch { return false; } });
  return {
    name: 'agentbench-pdfjs-assets',
    // Skipped for the SSR prerender build (scripts/build.mjs), which only renders the landing page.
    apply: (_config, env) => !env.isSsrBuild,
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        // Matched from the end, so it works whether or not the dev server has stripped the base path yet.
        const match = /\/pdfjs\/([a-z_]+)\/([^/\\]+)$/.exec((req.url ?? '').split(/[?#]/)[0]);
        if (!match || !folders.includes(match[1])) return next();
        let name: string;
        try { name = decodeURIComponent(match[2]); } catch { return next(); }
        if (name.includes('..') || /[/\\]/.test(name)) return next();
        const file = path.join(root, match[1], name);
        try { if (!statSync(file).isFile()) return next(); } catch { return next(); }
        res.setHeader('Content-Type', TYPES[path.extname(name)] ?? 'application/octet-stream');
        if (req.method === 'HEAD') { res.end(); return; }
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const folder of folders) {
        for (const name of readdirSync(path.join(root, folder))) {
          const file = path.join(root, folder, name);
          if (statSync(file).isFile()) this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: readFileSync(file) });
        }
      }
    },
  };
}
