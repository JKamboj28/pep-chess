import assets from 'pond:built-assets';
import { roomApi } from './rooms.mjs';

export default {
  async fetch(request,env) {
    const api = await roomApi(request,env);
    if (api) return api;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed.',{status:405,headers:{allow:'GET, HEAD'}});
    }
    const pathname = new URL(request.url).pathname;
    const path = pathname === '/' ? '/index.html' : pathname;
    const asset = Object.hasOwn(assets,path) ? assets[path] : null;
    if (!asset) return new Response('Not found.',{status:404});
    const headers = {
      'content-type': asset.type, 'etag':asset.etag, 'x-content-type-options':'nosniff',
      'cache-control': path === '/index.html' ? 'no-cache' : (/^\/assets\//.test(path) ? 'public,max-age=31536000,immutable' : 'public,max-age=3600')
    };
    if (request.headers.get('if-none-match') === asset.etag) return new Response(null,{status:304,headers});
    if (request.method === 'HEAD') return new Response(null,{headers});
    const binary = Uint8Array.from(atob(asset.bytes), letter => letter.charCodeAt(0));
    const body = asset.gzip ? new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip')) : binary;
    return new Response(body,{headers});
  }
};
