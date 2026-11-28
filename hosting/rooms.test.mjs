import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { roomApi } from './rooms.mjs';
import { applyAction, freshGame, syncClock } from './game.mjs';
import { Chess } from 'chess.js';

const epoch = 1770000000000;
const schema = readFileSync(new URL('./drizzle/0000_pond_rooms.sql',import.meta.url),'utf8');

function harness(env={}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  // Real SQLite enforces the same uniqueness and compare-and-set SQL as D1.
  function binding() {
    return { prepare(query) {
      const stmt = sqlite.prepare(query);
      function bound(args) {
        return {
          bind(...bindArgs) { return bound(bindArgs); },
          async first() { return stmt.get(...args) ?? null; },
          async run() { return {meta:{changes:stmt.run(...args).changes}}; }
        };
      }
      return bound([]);
    }};
  }
  async function api(path, {method='GET',token,data,key,now=epoch,headers={}}={}) {
    const request = new Request('https://pond.test'+path,{method,headers:{
      ...(token ? {authorization:'Bearer '+token} : {}), ...(key ? {'x-request-id':key} : {}),
      ...(data!==undefined ? {'content-type':'application/json'} : {}),...headers
    },body:data===undefined ? undefined : JSON.stringify(data)});
    const result = await roomApi(request,{DB:binding(),...env},now);
    return {status:result.status,body:await result.json()};
  }
  const create = (options={},extra={}) => api('/api/games',{method:'POST',data:options,...extra});
  const join = (id,extra={}) => api('/api/games/'+id+'/join',{method:'POST',...extra});
  const state = (id,token,now) => api('/api/games/'+id,{token,now});
  const act = (player,data,extra={}) => api('/api/games/'+player.gameId+'/actions',{method:'POST',token:player.token,data,...extra});
  return {sql:sqlite,api,create,join,state,act};
}

test('two independent seats play mate, clocks include increment, and a new request recovers all moves',async () => {
  const app = harness();
  const white = (await app.create({timeMs:60000,incrementMs:2000})).body;
  const black = (await app.join(white.gameId,{now:epoch+100})).body;
  assert.equal(black.state.status,'playing');
  assert.equal(black.state.clock.running,true);
  let result;
  for (const [i,[player,from,to]] of [[white,'f2','f3'],[black,'e7','e5'],[white,'g2','g4'],[black,'d8','h4']].entries()) {
    result = await app.act(player,{type:'move',from,to},{now:epoch+1100+i*1000});
    assert.equal(result.status,200);
  }
  const board = (await app.state(white.gameId,white.token,epoch+99999)).body;
  assert.equal(board.reason,'checkmate');
  assert.equal(board.result,'0-1');
  assert.equal(board.clock.running,false);
  assert.equal(board.clock.whiteMs,62000);
  assert.equal(board.clock.blackMs,62000);
  assert.deepEqual(board.moves.map(move=>move.san),['f3','e5','g4','Qh4#']);
  const replay = new Chess();
  replay.loadPgn(board.pgn);
  assert.equal(replay.fen(),board.fen);
  assert.equal(replay.isCheckmate(),true);
  assert.equal(JSON.stringify(board).includes(white.token),false);
});

test('retries of reservations and moves preserve exactly one seat and move',async () => {
  const app = harness();
  const firstKey = crypto.randomUUID();
  const creates = await Promise.all(Array.from({length:2},()=>app.create({colorPref:'black'},{key:firstKey})));
  const black = creates[0].body;
  assert.deepEqual(creates.map(r=>r.body.token),[black.token,black.token]);
  assert.equal(app.sql.prepare('SELECT count(*) AS count FROM pond_rooms').get().count,1);
  const joinKey=crypto.randomUUID();
  const attempts = await Promise.all([app.join(black.gameId,{key:joinKey}),app.join(black.gameId,{key:joinKey})]);
  const white=attempts[0].body;
  assert.equal(white.color,'white');
  assert.equal(attempts[1].body.token,white.token);
  assert.equal((await app.join(black.gameId,{key:crypto.randomUUID()})).status,409);
  const move = {type:'move',from:'e2',to:'e4',revision:white.state.revision};
  const key = crypto.randomUUID();
  const outcomes=await Promise.all([app.act(white,move,{key}), app.act(white,move,{key})]);
  assert.deepEqual(outcomes.map(r=>[r.status,r.body.moves.length]),[[200,1],[200,1]]);
  assert.equal((await app.act(black,{type:'move',from:'e7',to:'e5',revision:white.state.revision})).status,409);
  assert.equal((await app.act(black,{type:'move',from:'e7',to:'e5',revision:outcomes[0].body.revision})).status,200);
});

test('joining from two sessions reserves the single available seat atomically',async () => {
  const app = harness();
  const {gameId}= (await app.create()).body;
  const both=await Promise.all([app.join(gameId),app.join(gameId)]);
  assert.deepEqual(both.map(r=>r.status).sort(),[200,409]);
});

test('seat, turn, move legality, origin, stake and pending draw rules are enforced',async () => {
  const app=harness();
  const white=(await app.create()).body;
  const black=(await app.join(white.gameId)).body;
  const wrongRoom=(await app.create()).body;
  const example={type:'move',from:'g1',to:'f3'};
  assert.equal((await app.act({...white,token:undefined},example)).status,401);
  assert.equal((await app.act({...white,token:wrongRoom.token},example)).status,403);
  assert.equal((await app.act(black,example)).status,409);
  assert.equal((await app.act(white,{...example,from:'e2',to:'e5'})).status,409);
  assert.equal((await app.act(white,example,{headers:{origin:'https://elsewhere.test'}})).status,403);
  assert.deepEqual((await app.state(white.gameId)).body.moves,[]);
  assert.equal((await app.create({stake:5})).status,400);
  assert.equal((await app.create({timeMs:-1})).status,400);
  assert.equal((await app.api('/health')).body.stakingAvailable,false);
  assert.equal((await app.act(white,{type:'offer_draw'})).body.drawOffer,'white');
  assert.equal((await app.act(white,{type:'accept_draw'})).status,409);
  assert.equal((await app.act(black,{type:'decline_draw'})).body.drawOffer,null);
  await app.act(black,{type:'offer_draw'});
  const end=await app.act(white,{type:'accept_draw'});
  assert.deepEqual([end.body.status,end.body.result,end.body.reason],['ended','1/2-1/2','agreed draw']);
});

test('a clock starts when both seats are present and continues through disconnects',async () => {
  const app=harness();
  const host=(await app.create({timeMs:3000,colorPref:'black'})).body;
  const visitor=(await app.join(host.gameId,{now:epoch+90000})).body;
  assert.equal(visitor.state.clock.running,false);
  const connected=(await app.state(host.gameId,host.token,epoch+91500)).body;
  assert.equal(connected.clock.running,true);
  assert.equal(connected.clock.active,'w');
  const timeout=(await app.act(visitor,{type:'move',from:'a2',to:'a3'},{now:epoch+94501})).body;
  assert.equal(timeout.reason,'timeout');
  assert.equal(timeout.result,'0-1');
  assert.equal(timeout.moves.length,0);
  assert.equal((await app.state(host.gameId,null,epoch+100000)).body.result,'0-1');
});

test('when polling starts after the clock expires the terminal result is durable',async () => {
  const app=harness();
  const white=(await app.create({timeMs:1000})).body;
  const black=(await app.join(white.gameId)).body;
  await app.act(white,{type:'move',from:'d2',to:'d4'});
  const states=await Promise.all([app.state(white.gameId,white.token,epoch+8000),app.state(white.gameId,black.token,epoch+8000)]);
  for(const state of states) assert.deepEqual([state.body.status,state.body.reason,state.body.result,state.body.blackTimeMs],['ended','timeout','1-0',0]);
});

test('threefold repetition works after restarting request handlers between moves',async () => {
  const app=harness();
  const white=(await app.create()).body;
  const black=(await app.join(white.gameId)).body;
  for(let cycle=0;cycle<2;cycle++) for(const [player,from,to] of [[white,'g1','f3'],[black,'g8','f6'],[white,'f3','g1'],[black,'f6','g8']]) {
    const r=await app.act(player,{type:'move',from,to});
    assert.equal(r.status,200);
  }
  const result=(await app.state(white.gameId)).body;
  assert.equal(result.reason,'threefold repetition');
});

test('promotion, en passant, K-side castling, and bare-king flag draw share chess.js rules',() => {
  function arrange(fen) {
    const game=freshGame({});
    Object.assign(game,{fen,joined:true,status:'playing',turn:new Chess(fen).turn()});
    Object.assign(game.clock,{active:game.turn,since:epoch});
    return game;
  }
  const promotion=arrange('8/P6k/8/8/4K3/8/8/8 w - - 0 1');
  applyAction(promotion,'white',{type:'move',from:'a7',to:'a8',promotion:'n'},epoch);
  assert.equal(promotion.moves[0].promotion,'n');
  assert.equal(promotion.reason,'insufficient material');
  const ep=arrange('7k/8/8/3pP3/8/8/8/K7 w - d6 0 1');
  applyAction(ep,'white',{type:'move',from:'e5',to:'d6'},epoch);
  assert.equal(ep.moves[0].san,'exd6');
  assert.equal(new Chess(ep.fen).get('d5'),undefined);
  const castle=arrange('4k3/8/8/8/8/8/8/4K2R w K - 0 1');
  applyAction(castle,'white',{type:'move',from:'e1',to:'g1'},epoch);
  assert.equal(castle.moves[0].san,'O-O');
  const flag=arrange('7k/8/8/3P4/8/8/8/K7 w - - 0 1');
  syncClock(flag,epoch+300001,true);
  assert.equal(flag.reason,'timeout with insufficient material');
  assert.equal(flag.result,'1/2-1/2');
});


test('an operator can link a clean deposit origin while hosted rooms stay free', async () => {
  const cfg = {PEP_DEPOSIT_GAME_URL:'https://Deposit.Chesspond.co.nz:443/'};
  const app = harness(cfg);
  const room = (await app.create()).body;
  const health = (await app.api('/health?PEP_DEPOSIT_GAME_URL=https://untrusted.org')).body;
  assert.equal(health.depositGameUrl, 'https://deposit.chesspond.co.nz');
  assert.equal(health.stakingAvailable, false);
  assert.equal(health.multiplayer, true);
  assert.equal((await app.create({stake:'2'})).status, 400);
  cfg.PEP_DEPOSIT_GAME_URL = 'https://user:SECRET@deposit.chesspond.co.nz/';
  const invalid = (await app.api('/api/health')).body;
  assert.equal(invalid.depositGameUrl, null);
  assert.equal(JSON.stringify(invalid).includes('SECRET'), false);
  assert.equal((await app.join(room.gameId)).status, 200);
  assert.equal((await app.state(room.gameId)).body.gameId, room.gameId);
  assert.equal((await harness().api('/health?depositGameUrl=https://untrusted.org')).body.depositGameUrl, null);
});

test('deposit discovery rejects private or ambiguous URLs and credentials', async () => {
  const values = [
    'http://deposit.chesspond.co.nz','https://r:pass@pay.pep.co.nz','https://pay.pep.co.nz/?access_token=secret',
    'https://pay.pep.co.nz/#seat','https://pay.pep.co.nz/api/matches','https://pay.pep.co.nz/..','https://pay.pep.co.nz?',
    'https://localhost:4000','https://backend.internal','https://service.home.arpa','https://0x7f000001',
    'https://192.168.1.2','https://169.254.169.254','https://[::1]','https://[::ffff:127.0.0.1]',
    'https://[fd12::1]','https://[2001:db8::1]','https://127.0.0.1.'
  ];
  const cfg = {}, app=harness(cfg);
  for (const value of values) {
    cfg.PEP_DEPOSIT_GAME_URL = value;
    assert.equal((await app.api('/health')).body.depositGameUrl, null, value);
  }
  cfg.PEP_DEPOSIT_GAME_URL='https://[2606:4700::1111]:8443';
  assert.equal((await app.api('/health')).body.depositGameUrl,cfg.PEP_DEPOSIT_GAME_URL);
});
