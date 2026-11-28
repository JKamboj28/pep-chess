import depositGameOrigin from './deposit-origin.cjs';
import { GameError, applyAction, freshGame, opposite, present, snapshot, syncClock } from './game.mjs';

const RETENTION = 30 * 86400000;
const encoder = new TextEncoder();
const hex = value => Array.from(new Uint8Array(value), b => b.toString(16).padStart(2,'0')).join('');
const randomHex = bytes => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const keyBytes = value => Uint8Array.from(value.match(/../g), x => Number.parseInt(x, 16));

function response(data, status=200) {
  return Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
}

async function payload(request) {
  if (!request.body) return {};
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    throw new GameError(415, 'Expected a JSON request.');
  const reader = request.body.getReader();
  const parts = [];
  let len=0;
  while (true) {
    const {value,done} = await reader.read();
    if (done) break;
    len += value.byteLength;
    if (len > 4096) {
      await reader.cancel();
      throw new GameError(413,'Request too large.');
    }
    parts.push(value);
  }
  let data;
  try { data = JSON.parse(await new Blob(parts).text()); }
  catch { throw new GameError(400,'Invalid JSON.'); }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new GameError(400,'Expected a JSON object.');
  return data;
}

// The room key never leaves D1. A signed token is specific to both room and seat.
async function signingKey(row) {
  return crypto.subtle.importKey('raw',keyBytes(row.secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const seatMessage = (id,seat) => encoder.encode('pep-chess.v1/' + id + '/' + seat);
async function mint(row,seat) {
  const value = await crypto.subtle.sign('HMAC',await signingKey(row),seatMessage(row.id,seat));
  return seat + '.' + hex(value);
}
async function identity(row,game,request) {
  const auth = request.headers.get('authorization');
  if (!auth) return null;
  const match = /^Bearer (white|black)\.([0-9a-f]{64})$/.exec(auth);
  if (match && (game.joined || game.creator === match[1]) &&
      await crypto.subtle.verify('HMAC', await signingKey(row), keyBytes(match[2]), seatMessage(row.id,match[1]))) return match[1];
  throw new GameError(403,'This seat key is invalid.');
}

async function requestKey(request) {
  const key = request.headers.get('x-request-id');
  if (key === null) return null;
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(key))
    throw new GameError(400,'Expected a random UUID request identifier.');
  return hex(await crypto.subtle.digest('SHA-256',encoder.encode(key)));
}
async function admission(row,game,seat,now) {
  return {gameId:row.id,token:await mint(row,seat),color:seat,state:snapshot(row,game,now)};
}
function getDB(env) {
  if (!env.DB) throw new GameError(503, 'Room storage is unavailable.');
  return env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
}
async function create(request,db,now) {
  const body = await payload(request);
  const key = await requestKey(request);
  const game = freshGame(body);
  const id = randomHex(6);
  const row = {id,revision:0,secret:randomHex(32), white_seen:game.creator === 'white' ? now : null, black_seen:game.creator === 'black' ? now : null};
  await db.prepare('DELETE FROM pond_rooms WHERE id IN (SELECT id FROM pond_rooms WHERE expires_at < ? LIMIT 16)').bind(now).run();
  const result = await db.prepare('INSERT INTO pond_rooms(id,revision,secret,state,create_key,white_seen,black_seen,expires_at) VALUES(?,0,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
    .bind(id,row.secret,JSON.stringify(game),key,row.white_seen,row.black_seen,now + RETENTION).run();
  if (result.meta.changes !== 1) {
    const previous = key && await db.prepare('SELECT * FROM pond_rooms WHERE create_key=?').bind(key).first();
    if (!previous) throw new GameError(409,'Please retry creating the room.');
    const old = JSON.parse(previous.state);
    return response(await admission(previous,old,old.creator,now));
  }
  return response(await admission(row,game,game.creator,now),201);
}
async function useRoom(request,db,id,route,now) {
  const body = route === 'actions' ? await payload(request) : null;
  const key = route === 'join' || route === 'actions' ? await requestKey(request) : null;
  const columns = {white:'white_seen',black:'black_seen'};
  for (let attempt=0; attempt<4; attempt++) {
    const row = await db.prepare('SELECT * FROM pond_rooms WHERE id=?').bind(id).first();
    if (!row || row.expires_at <= now) throw new GameError(404,'Room not found or expired.');
    const game = JSON.parse(row.state);
    let seat = await identity(row,game,request);
    let changed = false;
    let joinKey = row.join_key;
    if (route === 'join') {
      if (seat) return response(await admission(row,game,seat,now));
      if (key && key === row.join_key) return response(await admission(row,game,opposite(game.creator),now));
      if (game.joined || game.status !== 'waiting') throw new GameError(409,'This room has no open seat.');
      seat = opposite(game.creator);
      game.joined = true;
      row[columns[seat]] = now;
      joinKey = key;
      changed = true;
    }
    if (route === 'actions' && !seat) throw new GameError(401,'Your seat key is required.');
    if (seat && route !== 'join' && (row[columns[seat]] == null || now - row[columns[seat]] >= 12000)) {
      // Independent presence timestamps must never invalidate a submitted board revision.
      const column = columns[seat];
      await db.prepare('UPDATE pond_rooms SET ' + column + '=? WHERE id=? AND (' + column + ' IS NULL OR ' + column + '<?)').bind(now,id,now-11000).run();
      row[column] = now;
    }
    const clockChanged = syncClock(game,now,present(row.white_seen,now) && present(row.black_seen,now));
    changed ||= clockChanged;
    if (route === 'actions') {
      if (key && game.lastAction?.[seat] === key) return response(snapshot(row,game,now));
      // Persist an elapsed deadline even if the action arriving at it is invalid or stale.
      if (!(clockChanged && game.status === 'ended')) {
        if (body.revision != null && body.revision !== row.revision) throw new GameError(409,'The board has changed. Refresh the position.');
        applyAction(game,seat,body,now);
        if (key) { game.lastAction ??= {}; game.lastAction[seat] = key; }
        changed = true;
      }
    }
    if (changed) {
      // The revision check serializes joins, moves and outcomes across Worker instances.
      const update = await db.prepare('UPDATE pond_rooms SET state=?, revision=revision+1,join_key=?,white_seen=MAX(COALESCE(white_seen,0),COALESCE(?,0)),black_seen=MAX(COALESCE(black_seen,0),COALESCE(?,0)),expires_at=? WHERE id=? AND revision=?')
        .bind(JSON.stringify(game),joinKey,row.white_seen,row.black_seen,now+RETENTION,id,row.revision).run();
      if (update.meta.changes !== 1) continue;
      row.revision++;
    }
    return response(route === 'join' ? await admission(row,game,seat,now) : snapshot(row,game,now));
  }
  throw new GameError(409,'The room changed during this action. Try again.');
}

// A null return delegates frontend routes to the Worker’s bundled assets.
export async function roomApi(request,env,now=Date.now()) {
  const {pathname,origin} = new URL(request.url);
  if (pathname === '/health' || pathname === '/api/health') {
    if (request.method !== 'GET') return response({error:'Method not allowed.'},405);
    const configured = depositGameOrigin(env.PEP_DEPOSIT_GAME_URL);
    const capabilities = {stakingAvailable:false,transport:'polling',depositGameUrl:configured === origin ? null : configured};
    try {
      await getDB(env).prepare('SELECT id FROM pond_rooms LIMIT 1').first();
      return response({ok:true,multiplayer:true,...capabilities});
    } catch { return response({ok:false,multiplayer:false,...capabilities,error:'Room storage is unavailable.'},503); }
  }
  if (!pathname.startsWith('/api/')) return null;
  try {
    if (request.method !== 'GET') {
      const source = request.headers.get('origin');
      if ((source && source !== origin) || request.headers.get('sec-fetch-site') === 'cross-site') throw new GameError(403,'Use the game on its own site.');
    }
    if (pathname === '/api/games' && request.method === 'POST') return await create(request,getDB(env),now);
    const match = /^\/api\/games\/([a-f0-9]{12})(?:\/(join|actions))?$/.exec(pathname);
    if (!match) throw new GameError(404,'Unknown room endpoint.');
    if (request.method !== (match[2] ? 'POST' : 'GET')) throw new GameError(405,'Method not allowed.');
    return await useRoom(request,getDB(env),match[1],match[2] || 'state',now);
  } catch (error) {
    if (error instanceof GameError) return response({error:error.message},error.status);
    console.error('Room storage operation failed', error.name);
    return response({error:'The room service is temporarily unavailable.'},503);
  }
}
