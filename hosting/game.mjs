import { Chess } from 'chess.js';

export const opposite = seat => seat === 'white' ? 'black' : 'white';
export const fullSeat = color => color === 'w' ? 'white' : 'black';
export const DRAW = '1/2-1/2';

export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function rule(condition, message) {
  if (!condition) throw new GameError(409, message);
}

function integer(value, fallback, min, max) {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < min || n > max) throw new GameError(400, 'Invalid time control.');
  return n;
}

function repetitionKey(fen) {
  // chess.js omits an en passant square when that capture is not legal.
  return fen.split(' ').slice(0, 4).join(' ');
}

export function freshGame(options) {
  if (options.stake != null && options.stake !== '' && Number(options.stake) !== 0)
    throw new GameError(400, 'This table supports free games only.');
  const preference = options.colorPref ?? 'white';
  if (!['white', 'black', 'random'].includes(preference)) throw new GameError(400, 'Unknown colour.');
  const creator = preference === 'random' ? (crypto.getRandomValues(new Uint8Array(1))[0] & 1 ? 'white' : 'black') : preference;
  const time = integer(options.timeMs, 300000, 1000, 86400000);
  const increment = integer(options.incrementMs, 0, 0, 300000);
  const fen = new Chess().fen();
  return {
    creator, joined:false, status:'waiting', result:'', reason:'', fen, turn:'w',
    moves:[], repeats:{[repetitionKey(fen)]:1}, drawOffer:null, drawOfferCount:{white:0,black:0},
    clock:{initialMs:time,incrementMs:increment,whiteMs:time,blackMs:time,active:'w',since:null}
  };
}

function remaining(game, now) {
  const clock = game.clock;
  const times = {whiteMs:clock.whiteMs, blackMs:clock.blackMs};
  const key = fullSeat(clock.active) + 'Ms';
  if (clock.since !== null) times[key] = Math.max(0, times[key] - Math.max(0, now - clock.since));
  return times;
}

function settleClock(game, now) {
  Object.assign(game.clock, remaining(game,now));
  game.clock.since = null;
}

function finish(game, result, reason, now) {
  settleClock(game,now);
  Object.assign(game, {status:'ended',result,reason,drawOffer:null});
}

function winFor(seat) { return seat === 'white' ? '1-0' : '0-1'; }

function canMate(chess, seat) {
  const pieces = chess.board().flat().filter(piece => piece && piece.type !== 'k');
  const mine = pieces.filter(piece => fullSeat(piece.color) === seat);
  if (mine.length === 0) return false;
  if (mine.some(piece => 'qpr'.includes(piece.type))) return true;
  if (mine.some(piece => piece.type === 'n')) {
    // A lone knight needs an enemy pawn, rook, bishop or knight to help box the king.
    return mine.length > 1 || pieces.some(piece => fullSeat(piece.color) !== seat && piece.type !== 'q');
  }
  // Bishops confined to one colour cannot finish the mate on their own.
  // An opposing bishop on the other colour, pawn or knight can change that.
  if (pieces.some(piece => 'pn'.includes(piece.type))) return true;
  const colours = new Set(pieces.filter(piece => piece.type === 'b').map(piece => chess.squareColor(piece.square)));
  return colours.size > 1;
}

export function syncClock(game, now, bothPresent) {
  if (game.status === 'ended' || !game.joined) return false;
  if (game.clock.since === null) {
    if (!bothPresent) return false;
    game.status = 'playing';
    game.clock.since = now;
    return true;
  }
  const active = fullSeat(game.clock.active);
  if (remaining(game,now)[active + 'Ms'] > 0) return false;
  const winner = opposite(active);
  if (canMate(new Chess(game.fen), winner)) finish(game, winFor(winner), 'timeout', now);
  else finish(game, DRAW, 'timeout with insufficient material', now);
  return true;
}

function applyMove(game, seat, payload, now) {
  rule(fullSeat(game.turn) === seat, 'It is the other player’s turn.');
  rule(game.clock.since !== null, 'Waiting for both players to connect.');
  const {from,to,promotion} = payload;
  if (typeof from !== 'string' || typeof to !== 'string' ||
      !/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to) ||
      (promotion != null && !['q','r','b','n'].includes(promotion))) throw new GameError(400,'Invalid move.');
  const chess = new Chess(game.fen);
  let moved;
  try { moved = chess.move({from,to,...(promotion ? {promotion} : {})}); }
  catch { throw new GameError(409,'That move is not legal.'); }
  settleClock(game,now);
  game.clock[seat + 'Ms'] += game.clock.incrementMs;
  game.clock.active = chess.turn();
  game.clock.since = now;
  game.moves.push({from,to,san:moved.san,piece:moved.piece,color:moved.color,
    ...(moved.promotion ? {promotion:moved.promotion} : {}),
    ...(moved.captured ? {captured:moved.captured} : {})});
  game.fen = chess.fen();
  game.turn = chess.turn();
  if (game.drawOffer && game.drawOffer !== seat) game.drawOffer = null;
  if (moved.piece === 'p' || moved.captured) game.repeats = {};
  const key = repetitionKey(game.fen);
  game.repeats[key] = (game.repeats[key] ?? 0) + 1;
  if (chess.isCheckmate()) finish(game,winFor(seat),'checkmate',now);
  else if (chess.isStalemate()) finish(game,DRAW,'stalemate',now);
  else if (chess.isInsufficientMaterial()) finish(game,DRAW,'insufficient material',now);
  else if (game.repeats[key] >= 3) finish(game,DRAW,'threefold repetition',now);
  else if (chess.isDrawByFiftyMoves()) finish(game,DRAW,'fifty-move rule',now);
}

export function applyAction(game, seat, action, now) {
  rule(game.status !== 'ended','This game is over.');
  if (action.type === 'abort') {
    rule(game.moves.length === 0 || (seat === 'black' && game.moves.length === 1), 'The opening is complete. Resign or agree a draw.');
    finish(game,'','aborted',now);
    return;
  }
  rule(game.status === 'playing','Waiting for the other player.');
  switch (action.type) {
    case 'move': applyMove(game,seat,action,now); return;
    case 'resign': finish(game,winFor(opposite(seat)),'resignation',now); return;
    case 'offer_draw':
      rule(!game.drawOffer,'A draw offer is already pending.');
      rule(game.drawOfferCount[seat] < 3,'You have used your three draw offers.');
      game.drawOffer = seat;
      game.drawOfferCount[seat]++;
      return;
    case 'accept_draw':
    case 'decline_draw':
      rule(game.drawOffer === opposite(seat),'There is no draw offer from the opponent.');
      if (action.type === 'accept_draw') finish(game,DRAW,'agreed draw',now);
      else game.drawOffer = null;
      return;
    default: throw new GameError(400,'Unknown action.');
  }
}

function gamePgn(game) {
  const result = game.result || '*';
  const moves = game.moves.map((move,i) => (i % 2 ? '' : (i/2+1) + '. ') + move.san);
  return '[Event "PEP Chess"]\n[Result "' + result + '"]\n\n' + [...moves,result].join(' ');
}

export const present = (seen, now) => seen != null && now - seen < 45000;

export function snapshot(row, game, now) {
  const time = remaining(game,now);
  const player = seat => game.creator === seat || game.joined ? {connected:present(row[seat + '_seen'],now)} : null;
  return {
    gameId:row.id,revision:row.revision,serverNow:now,creatorColor:game.creator,status:game.status,
    fen:game.fen,pgn:gamePgn(game),turn:game.turn,moves:game.moves,result:game.result,reason:game.reason,
    drawOffer:game.drawOffer,drawOfferCount:game.drawOfferCount,
    clock:{...time,active:game.clock.active,initialMs:game.clock.initialMs,incrementMs:game.clock.incrementMs,running:game.clock.since !== null},
    whiteTimeMs:time.whiteMs,blackTimeMs:time.blackMs,players:{white:player('white'),black:player('black')},
    pep:{stake:null,matchId:null,status:'off',error:null,whiteAddressSet:false,blackAddressSet:false,txIds:[]}
  };
}
