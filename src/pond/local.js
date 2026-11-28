import { Chess, DEFAULT_POSITION } from 'chess.js'

const DRAW = '1/2-1/2'
const resultFor = color => color === 'w' ? '1-0' : '0-1'
const other = color => color === 'w' ? 'b' : 'w'
const clockKey = color => color === 'w' ? 'whiteMs' : 'blackMs'

export function newGame(options = {}, now = Date.now()) {
  const { mode = 'bot', color = 'w', level = 'medium', timeMs = 0, incrementMs = 0, fen = DEFAULT_POSITION } = options
  const chess = new Chess(fen)
  const initialMs = Math.max(0, Number(timeMs) || 0)
  const increment = initialMs ? Math.max(0, Number(incrementMs) || 0) : 0
  const state = {
    id: globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`,
    mode, color, level, timeMs: initialMs, incrementMs: increment, initialFen: fen,
    fen: chess.fen(), turn: chess.turn(), moves: [], pgn: chess.pgn(),
    status: 'playing', result: '', reason: '', timestamp: now,
    clock: { initialMs, incrementMs: increment, whiteMs: initialMs, blackMs: initialMs, active: chess.turn(), running: false },
  }
  const ending = boardEnding(chess)
  return ending ? finish(state, ...ending, now, chess) : state
}

export function clockAt(state, now = Date.now()) {
  const clock = state.clock
  if (!clock.running || state.status !== 'playing') return clock
  const key = clockKey(clock.active)
  const elapsed = Math.max(0, now - state.timestamp)
  return { ...clock, [key]: Math.max(0, clock[key] - elapsed) }
}

// Replay the record, including promotions, so the rules engine can count repeated positions.
function replay(state) {
  const chess = new Chess(state.initialFen || DEFAULT_POSITION)
  for (const move of state.moves) chess.move(move)
  return chess
}

function boardEnding(chess) {
  if (chess.isCheckmate()) return [resultFor(other(chess.turn())), 'checkmate']
  if (chess.isStalemate()) return [DRAW, 'stalemate']
  if (chess.isInsufficientMaterial()) return [DRAW, 'insufficient material']
  if (chess.isThreefoldRepetition()) return [DRAW, 'threefold repetition']
  if (chess.isDrawByFiftyMoves()) return [DRAW, 'fifty-move rule']
  return null
}

function finish(state, result, reason, now, chess = replay(state)) {
  chess.setHeader('Result', result)
  return { ...state, status: 'ended', result, reason, pgn: chess.pgn(),
    clock: { ...clockAt(state, now), running: false }, timestamp: Math.max(now, state.timestamp) }
}

// Mating possibility (including cooperative play) differs from being able to force mate.
function hasMatingMaterial(chess, color) {
  const pieces = chess.board().flat().filter(p => p && p.type !== 'k')
  const own = pieces.filter(p => p.color === color)
  if (!own.length || chess.isInsufficientMaterial()) return false
  if (own.some(p => 'pqr'.includes(p.type))) return true
  if (own.some(p => p.type === 'n')) {
    return own.length > 1 || pieces.some(p => p.color !== color && p.type !== 'q')
  }
  // Opposite-colour bishops, a pawn, or a knight can obstruct the defending king's flight.
  return pieces.some(p => p.type === 'p' || p.type === 'n') ||
    new Set(pieces.filter(p => p.type === 'b').map(p => chess.squareColor(p.square))).size > 1
}

export function tickLocal(state, now = Date.now()) {
  if (state.status !== 'playing' || !state.clock.running) return state
  if (clockAt(state, now)[clockKey(state.clock.active)] > 0) return state
  const opponent = other(state.clock.active)
  const chess = replay(state)
  return hasMatingMaterial(chess, opponent)
    ? finish(state, resultFor(opponent), 'timeout', now, chess)
    : finish(state, DRAW, 'timeout · insufficient material', now, chess)
}

export function moveLocal(state, move, now = Date.now()) {
  const current = tickLocal(state, now)
  if (current.status !== 'playing' || !move) return current
  const chess = replay(current)
  let played
  try { played = chess.move(move) } catch { return current }
  const { from, to, promotion, san, color, captured, piece, after } = played
  const entry = { from, to, san, color, piece, after, ...(promotion && {promotion}), ...(captured && {captured}) }
  const clock = { ...clockAt(current, now), active: chess.turn(), running: current.timeMs > 0 }
  if (clock.running) clock[clockKey(color)] += clock.incrementMs
  const next = { ...current, fen: after, turn: chess.turn(), moves: [...current.moves, entry],
    pgn: chess.pgn(), clock, timestamp: Math.max(current.timestamp, now) }
  const ending = boardEnding(chess)
  return ending ? finish(next, ...ending, now, chess) : next
}

// Undo the last `plies` half-moves of a game still in progress (bot games
// take back the player's move and the bot's reply together). Clocks keep the
// time already spent, as on Lichess.
export function takebackLocal(state, plies = 1, now = Date.now()) {
  const current = tickLocal(state, now)
  if (current.status !== 'playing' || plies < 1 || current.moves.length < plies) return current
  const moves = current.moves.slice(0, current.moves.length - plies)
  const chess = new Chess(current.initialFen || DEFAULT_POSITION)
  for (const move of moves) chess.move(move)
  const clock = { ...clockAt(current, now), active: chess.turn() }
  if (!moves.length) clock.running = false
  return { ...current, moves, fen: chess.fen(), turn: chess.turn(), pgn: chess.pgn(), clock,
    timestamp: Math.max(current.timestamp, now), takebacks: (current.takebacks || 0) + 1 }
}

export function endLocal(state, action, side = state.turn, now = Date.now()) {
  const current = tickLocal(state, now)
  if (current.status !== 'playing') return current
  if (action === 'draw') return finish(current, DRAW, 'draw agreement', now)
  if (action === 'resign' && (side === 'w' || side === 'b')) return finish(current, resultFor(other(side)), 'resignation', now)
  return current
}
