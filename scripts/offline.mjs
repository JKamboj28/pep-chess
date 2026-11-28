// Make a portable version of the production client. Run `npm run build` first.
import {readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync} from 'node:fs'
import {dirname, extname, relative, resolve, isAbsolute, join, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = resolve(root, 'dist')
const output = process.argv[2]
if (!output) throw new Error('Usage: node scripts/offline.mjs <output.html>')
const destination = resolve(output)
const types = {'.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.ico':'image/x-icon', '.woff2':'font/woff2', '.woff':'font/woff'}

function localFile(url, from = dist) {
  if (/^(?:[a-z]+:|\/\/)/i.test(url)) throw new Error(`External build resource: ${url}`)
  const name = decodeURIComponent(url.split(/[?#]/, 1)[0])
  const file = name.startsWith('/') ? resolve(dist, '.' + name) : resolve(from, name)
  const within = relative(dist, file)
  if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw new Error(`Asset outside dist: ${url}`)
  return file
}
function dataUri(file) {
  const mime = types[extname(file).toLowerCase()]
  if (!mime) throw new Error(`Unknown offline asset type: ${file}`)
  return `data:${mime};base64,${readFileSync(file).toString('base64')}`
}
function walk(directory) {
  return readdirSync(directory, {withFileTypes:true}).flatMap(d => d.isDirectory() ? walk(join(directory,d.name)) : join(directory,d.name))
}
function inlineCss(file) {
  let css = readFileSync(file,'utf8')
  css = css.replace(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?\s*;/gi, (_match,url) => inlineCss(localFile(url,dirname(file))))
  if (/@import\b/i.test(css)) throw new Error(`Unresolved stylesheet import in ${file}`)
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, _q, value) => {
    if (/^(?:data:|#)/i.test(value)) return m
    return `url("${dataUri(localFile(value.trim(),dirname(file)))}")`
  })
}
const attr = (tag,key) => tag.match(new RegExp(`\\b${key}\\s*=\\s*["']([^"']*)["']`,'i'))?.[1]
const escapeScript = s => s.replace(/<\/script/gi, '<\\/script')
const assets = {}, notices = []
for (const file of [...walk(resolve(dist,'pieces')), ...walk(resolve(dist,'pond'))]) {
  const url = '/' + relative(dist,file).split('\\').join('/')
  if (types[extname(file)]?.startsWith('image/')) assets[url] = dataUri(file)
  if (extname(file) === '.txt') notices.push(readFileSync(file, 'utf8'))
}
for (const pkg of ['chess.js','react','react-dom','scheduler','socket.io-client','engine.io-client','socket.io-parser','engine.io-parser','@socket.io/component-emitter','debug','ms','xmlhttprequest-ssl']) {
  const dir = join(root,'node_modules',pkg)
  if (!existsSync(dir)) continue
  const license = readdirSync(dir).find(name => /^(license|licence)(?:\..+)?$/i.test(name))
  if (license) notices.push(`${pkg}\n\n${readFileSync(join(dir,license),'utf8')}`)
}
let html = readFileSync(join(dist,'index.html'),'utf8'), entry
html = html.replace(/<script\b[^>]*>\s*<\/script>/gi, tag => {
  if (attr(tag,'type') !== 'module' || !attr(tag,'src') || entry) throw new Error('Expected one production module entry')
  entry = localFile(attr(tag,'src'))
  return ''
})
if (!entry) throw new Error('Missing JavaScript entry. Run npm run build first.')
html = html.replace(/<link\b[^>]*>/gi, tag => {
  const rel = attr(tag,'rel'), url = attr(tag,'href')
  if (rel === 'stylesheet') return '<style>' + inlineCss(localFile(url)).replace(/<\/style/gi,'<\\/style') + '</style>'
  if (rel === 'icon') return `<link rel="icon" href="${dataUri(localFile(url))}">`
  if (rel === 'preload' || rel === 'modulepreload') return ''
  throw new Error(`Unsupported linked resource: ${tag}`)
})
// Bundle any Vite code-split imports into one classic script, usable directly from file://.
const result = await build({entryPoints:[entry], bundle:true, write:false, format:'iife', target:'es2020', platform:'browser', minify:true, legalComments:'inline'})
const script = result.outputFiles[0].text
const policy = "default-src 'none'; script-src 'unsafe-inline' blob: data:; worker-src blob: data:; child-src blob: data:; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
html = html.replace(/<head>/i, `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`)
html = html.replace(/<\/body>/i, () => `<script id="pond-assets">window.POND_OFFLINE=true;window.POND_ASSETS=Object.freeze(${escapeScript(JSON.stringify(assets))});</script>\n<script id="pond-app">${escapeScript(script)}</script>\n<script type="text/plain" id="pond-licenses">${escapeScript(notices.join('\n\n––––––––––\n\n'))}</script>\n</body>`)
mkdirSync(dirname(destination),{recursive:true})
writeFileSync(destination,html)
console.log(`Wrote ${destination} (${Buffer.byteLength(html)} bytes, ${Object.keys(assets).length} images).`)
