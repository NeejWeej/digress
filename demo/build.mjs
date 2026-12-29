#!/usr/bin/env node
// Builds the demo site: the real page (web/) with demo/demo.js in front of it answering /api/* in the browser.
//   node demo/build.mjs [out-dir]      (default: _site)
// The page's own code isn't changed, only two <script> tags added at the top of <head>, so the demo is
// whatever web/ is now. The product tour is a separate document. .github/workflows/demo.yml
// publishes the site to Cloudflare after Tests passes on main.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideDocs } from '../server/guide.mjs';
import { libPaths, libFile } from '../server/libs.mjs';
import { ALL_TOOLS, MAX_TOOL_CALLS, MAX_CARD_CALLS, MAX_SUGGESTED_PATHS, MAX_WIKI_WRITES } from '../server/doctools.mjs';
import { buildTour } from './tour/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '_site'));
const from = (...p) => path.join(ROOT, ...p);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'demo'), { recursive: true });

let html = fs.readFileSync(from('web', 'index.html'), 'utf8');
const at = html.indexOf('<head>');
if (at < 0) throw new Error('web/index.html has no <head> to put the demo scripts in');
html = html.slice(0, at + 6) + '\n<script type="module" src="demo/replies.js"></script>\n<script src="demo/demo.js"></script>' + html.slice(at + 6);
fs.writeFileSync(path.join(OUT, 'index.html'), html);
// Build the download and the built-in conversation from the same authored material.
// Version it separately so an edit to a Wiki lesson doesn't reset the PDF or HTTPS.
const sky = buildTour(OUT, html, process.argv.includes('--record-tour'));
const seed = JSON.parse(fs.readFileSync(from('demo', 'seed.json'), 'utf8'));
if (seed.v !== 0) { // make_sample.py needs a completely empty browser to record the other samples.
  const key = 'convs/' + sky.id;
  if (Object.hasOwn(seed.store, key)) throw new Error('Duplicate demo conversation ' + sky.id);
  seed.store[key] = { ...sky, folder: 'Demo conversations', rev: 1 };
  seed.revisions = { [sky.id]: crypto.createHash('sha256').update(JSON.stringify(seed.store[key])).digest('hex') };
}
fs.writeFileSync(path.join(OUT, 'demo', 'seed.json'), JSON.stringify(seed));

// the rest of web/, except the service worker: the demo has its own (demo/sw.js), which keeps nothing offline and
// only makes a visit after a deploy get the new page
for (const f of fs.readdirSync(from('web'))) if (f !== 'index.html' && f !== 'sw.js') fs.cpSync(from('web', f), path.join(OUT, f), { recursive: true });
fs.copyFileSync(from('demo', 'sw.js'), path.join(OUT, 'sw.js'));
for (const f of ['demo.js', 'replies.js', 'sample.pdf', 'sample-diagram.png']) fs.copyFileSync(from('demo', f), path.join(OUT, 'demo', f));
// the server's Gemini code, its tools' sessions and its request checks, which demo.js runs as they are (no copies)
fs.mkdirSync(path.join(OUT, 'demo', 'server'), { recursive: true });
for (const f of ['gemini.mjs', 'doctools.mjs', 'content.mjs']) fs.copyFileSync(from('server', f), path.join(OUT, 'demo', 'server', f));

// the libraries and fonts, from node_modules when installed (lib/, as the server serves them); the page uses a CDN for any missing
for (const l of libPaths()) {
  const f = libFile(l);
  if (f) { fs.mkdirSync(path.dirname(path.join(OUT, 'lib', l)), { recursive: true }); fs.copyFileSync(f, path.join(OUT, 'lib', l)); }
}

// what "Ask about Digress" reads (GET /api/guide on the real server)
const docs = guideDocs().filter(([f]) => fs.existsSync(from(f))).map(([file, name]) => ({ name, file, text: fs.readFileSync(from(file), 'utf8') }));
fs.writeFileSync(path.join(OUT, 'demo', 'guide.json'), JSON.stringify({ docs }));
// the tools the model can be given, for the Prompts page (GET /api/tools on the real server)
fs.writeFileSync(path.join(OUT, 'demo', 'tools.json'), JSON.stringify({ tools: ALL_TOOLS.map((t) => ({ name: t.name, description: t.description, schema: t.schema })), maxCalls: MAX_TOOL_CALLS, maxCards: MAX_CARD_CALLS, maxPaths: MAX_SUGGESTED_PATHS, maxWikiWrites: MAX_WIKI_WRITES }));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
// Cloudflare Workers static-asset headers: strict CSP without 'unsafe-inline' for scripts
// (exact SHA-256 hashes of the fixed inline boot scripts in web/index.html are computed at build time),
// connect-src allows only self + Gemini for browser BYOK, no-cache on app files, immutable on /lib/*.
const FRAME_CSP = (fs.readFileSync(path.join(OUT, 'widget-frame.html'), 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1];
if (!FRAME_CSP) throw new Error('web/widget-frame.html has no Content-Security-Policy meta tag');
const WIKI_FRAME_CSP = (fs.readFileSync(path.join(OUT, 'wiki-frame.html'), 'utf8').match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1];
if (!WIKI_FRAME_CSP) throw new Error('web/wiki-frame.html has no Content-Security-Policy meta tag');
const scriptHashes = [];
for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
  const h = crypto.createHash('sha256').update(m[1], 'utf8').digest('base64');
  scriptHashes.push(`'sha256-${h}'`);
}
fs.writeFileSync(path.join(OUT, '_headers'), [
  '/*',
  `  Content-Security-Policy: default-src 'self'; script-src 'self' ${scriptHashes.join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' https://generativelanguage.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  X-Frame-Options: DENY',
  '  Cache-Control: no-cache',
  '',
  '/lib/*',
  '  Cache-Control: public, max-age=31536000, immutable',
  '',
  // the interactive diagrams' engine room (web/widget-frame.html): its own policy, from its meta tag (no connections;
  // WebAssembly and a blob: worker allowed only there), framed only by this site. After /*, so its detaches (!) apply.
  // Workers redirects the .html request to /widget-frame. The final response needs the same headers.
  ...['/widget-frame.html', '/widget-frame'].flatMap(route => [
    route,
    '  ! Content-Security-Policy',
    '  ! X-Frame-Options',
    `  Content-Security-Policy: ${FRAME_CSP}; frame-ancestors 'self'`,
    '  X-Frame-Options: SAMEORIGIN',
    '',
  ]),
  ...['/wiki-frame.html', '/wiki-frame'].flatMap(route => [
    route,
    '  ! Content-Security-Policy',
    '  ! X-Frame-Options',
    `  Content-Security-Policy: ${WIKI_FRAME_CSP}; frame-ancestors 'self'`,
    '  X-Frame-Options: SAMEORIGIN',
    '',
  ]),
].join('\n'));
console.log('demo site built in', OUT);
