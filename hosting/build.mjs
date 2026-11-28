// Run from the game root after the Vite frontend build.
// Embedding the bounded, compressed web assets makes this Worker portable
// across Site runtimes, without an additional static asset binding.
import path from 'node:path';
import { readFile, readdir, mkdir, cp, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.cwd();
const dest = path.join(root,'dist');
const client = process.argv[2] ? path.resolve(process.argv[2]) : dest;
const manifestPath = path.join(root,'.openai/hosting.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (manifest.d1 !== 'DB' || manifest.static != null) throw new Error('Declare the DB D1 binding and omit static in .openai/hosting.json.');
if (!(await stat(path.join(client,'index.html'))).isFile()) throw new Error('Build the browser frontend before the Worker.');

const types = {
  '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpeg':'image/jpeg','.jpg':'image/jpeg',
  '.webp':'image/webp','.avif':'image/avif','.ico':'image/x-icon','.ttf':'font/ttf','.otf':'font/otf',
  '.woff2':'font/woff2','.woff':'font/woff','.json':'application/json','.md':'text/plain; charset=utf-8',
  '.txt':'text/plain; charset=utf-8','.webmanifest':'application/manifest+json','.gif':'image/gif',
  '.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav','.wasm':'application/wasm'
};
const assets = Object.create(null);
async function collect(dir) {
  const entries = await readdir(dir, {withFileTypes:true});
  for (const entry of entries) {
    if (entry.name.startsWith('.') || (dir === dest && ['server','client'].includes(entry.name))) continue;
    const file = path.join(dir,entry.name);
    if (entry.isDirectory()) { await collect(file); continue; }
    if (!entry.isFile()) throw new Error('Unexpected file in frontend output: ' + file);
    const ext = path.extname(file).toLowerCase();
    if (!types[ext]) throw new Error('Unrecognized public asset type: ' + file);
    const key = '/' + path.relative(client,file).split(path.sep).map(encodeURIComponent).join('/');
    const raw = await readFile(file);
    const compressed = gzipSync(raw,{level:9});
    const gzip = compressed.length + 16 < raw.length;
    assets[key] = {
      type:types[ext],etag:'"' + createHash('sha256').update(raw).digest('hex').slice(0,24) + '"',
      gzip,bytes:(gzip ? compressed : raw).toString('base64')
    };
  }
}
await collect(client);
await mkdir(path.join(dest,'server'),{recursive:true});
await mkdir(path.join(dest,'.openai'),{recursive:true});
await cp(manifestPath,path.join(dest,'.openai/hosting.json'));
await cp(path.join(here,'drizzle'),path.join(dest,'.openai/drizzle'),{recursive:true});
await build({
  entryPoints:[path.join(here,'worker.mjs')], outfile:path.join(dest,'server/index.js'), bundle:true,
  format:'esm', target:'es2022', platform:'browser', minify:true, legalComments:'inline',
  plugins:[{ name:'pond-assets', setup(builder) {
    builder.onResolve({filter:/^pond:built-assets$/},() => ({path:'index',namespace:'pond-assets'}));
    builder.onLoad({filter:/.*/,namespace:'pond-assets'},() => ({contents:JSON.stringify(assets),loader:'json'}));
  } }]
});
const script = await readFile(path.join(dest,'server/index.js'));
const bytes = gzipSync(script).length;
if (bytes > 3 * 1024 * 1024) throw new Error('Worker exceeds the portable 3 MiB compressed size budget.');
console.log('Built PEP Chess Worker with',Object.keys(assets).length,'browser assets and D1 migrations (' + bytes + ' bytes compressed).');
