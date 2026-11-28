import { Chess, DEFAULT_POSITION } from 'chess.js'

const VALUE = { p: 100, n: 318, b: 333, r: 510, q: 940, k: 0 }
const MATE = 40000
const SETTINGS = {
  easy: { depth: 2, budget: 140, noise: 18, extensions: 0 },
  medium: { depth: 3, budget: 430, noise: 0, extensions: 1 },
  hard: { depth: 5, budget: 1250, noise: 0, extensions: 2 },
}
const shortMove = m => ({ from: m.from, to: m.to, ...(m.promotion && { promotion: m.promotion }) })
const positionKey = fen => fen.split(' ', 4).join(' ')

// A short repertoire gives the pond opponents sound opening moves and different games.
const OPENINGS = [
  ['e4','e5','Nf3','Nc6','Bc4','Bc5','c3','Nf6'],
  ['e4','e5','Nf3','Nc6','Bb5','a6','Ba4','Nf6'],
  ['e4','c5','Nf3','d6','d4','cxd4','Nxd4','Nf6'],
  ['e4','c6','d4','d5','Nc3','dxe4','Nxe4','Bf5'],
  ['d4','d5','c4','e6','Nc3','Nf6','Bg5','Be7'],
  ['d4','Nf6','c4','g6','Nc3','Bg7','e4','d6'],
  ['Nf3','Nf6','c4','g6','Nc3','Bg7'],
  ['c4','e5','Nc3','Nf6','Nf3','Nc6'],
]
let book
function lookupOpening(fen) {
  if (!book) {
    book = new Map()
    for (const line of OPENINGS) {
      const chess = new Chess(DEFAULT_POSITION)
      for (const san of line) {
        const key = positionKey(chess.fen())
        const reply = chess.move(san)
        if (!book.has(key)) book.set(key, new Map())
        book.get(key).set(san, shortMove(reply))
      }
    }
  }
  const replies = [...(book.get(positionKey(fen))?.values() || [])]
  return replies[Math.floor(Math.random() * replies.length)]
}

// Static evaluation is in centipawns from White's perspective.
function evaluate(fen) {
  const board = fen.split(' ', 1)[0]
  const pawns = [Array(8).fill(0), Array(8).fill(0)]
  const bishops = [0, 0], kings = [null, null]
  let score = 0, phase = 0, rank = 7, file = 0
  for (const mark of board) {
    if (mark === '/') { rank--; file = 0; continue }
    if (mark >= '1' && mark <= '8') { file += Number(mark); continue }
    const type = mark.toLowerCase(), white = mark !== type, side = white ? 0 : 1
    const progress = white ? rank : 7 - rank
    const center = 7 - Math.abs(file - 3.5) - Math.abs(rank - 3.5)
    let value = VALUE[type]
    if (type === 'p') {
      pawns[side][file]++
      value += [0,0,5,12,22,42,72,0][progress] + center * 2
      if (file >= 2 && file <= 5 && progress >= 2 && progress <= 4) value += 10
    } else if (type === 'n') {
      value += center * 9 - (progress === 0 ? 14 : 0); phase++
    } else if (type === 'b') {
      value += center * 5 - (progress === 0 ? 10 : 0); bishops[side]++; phase++
    } else if (type === 'r') {
      value += (progress === 6 ? 20 : 0) + center; phase += 2
    } else if (type === 'q') {
      value += center * 2; phase += 4
    } else {
      kings[side] = {file, progress, center}
    }
    score += white ? value : -value
    file++
  }
  const opening = Math.min(1, phase / 18)
  for (const side of [0, 1]) {
    let bonus = bishops[side] >= 2 ? 27 : 0
    for (let f=0; f<8; f++) {
      const count = pawns[side][f]
      bonus -= Math.max(0, count - 1) * 15
      if (count && !pawns[side][f-1] && !pawns[side][f+1]) bonus -= 9
    }
    const king = kings[side]
    if (king) {
      const sheltered = king.progress === 0 && [1,2,6].includes(king.file) ? 32 : 0
      bonus += opening * (sheltered - king.progress * 9) + (1-opening) * king.center * 9
    }
    score += side === 0 ? bonus : -bonus
  }
  return score
}

function priority(move) {
  if (move.san.endsWith('#')) return MATE
  return (move.captured ? 1000 + VALUE[move.captured] * 9 - VALUE[move.piece] : 0) +
    (move.promotion ? VALUE[move.promotion] * 8 : 0) +
    (move.san.endsWith('+') ? 120 : 0) + (move.san.startsWith('O-') ? 80 : 0)
}

const DEADLINE = Symbol('search deadline')
export function chooseMove(fen, requestedLevel = 'medium', previousPositions = []) {
  const level = String(requestedLevel).toLowerCase()
  const settings = SETTINGS[level] || SETTINGS[{'1':'easy','2':'medium','3':'hard',beginner:'easy',expert:'hard'}[level]] || SETTINGS.medium
  const board = new Chess(fen)
  if (board.isGameOver()) return null
  const rootMoves = board.moves({verbose:true})
  const mate = rootMoves.find(m => m.san.endsWith('#'))
  if (mate) return shortMove(mate)
  const opening = lookupOpening(fen)
  if (opening) return opening

  const deadline = performance.now() + settings.budget
  const direction = board.turn() === 'w' ? 1 : -1
  // Use chess.js legal moves throughout. Its generated `after` includes en passant and castling rights.
  const positions = new Map(), seen = new Map()
  for (const position of previousPositions) {
    const key = positionKey(position)
    seen.set(key, (seen.get(key) || 0) + 1)
  }
  const rootKey = positionKey(fen)
  if (!seen.has(rootKey)) seen.set(rootKey, 1)
  function legalMoves(position) {
    let moves = positions.get(position)
    if (!moves) {
      moves = new Chess(position, {skipValidation:true}).moves({verbose:true}).sort((a,b) => priority(b)-priority(a))
      if (positions.size < 2500) positions.set(position, moves)
    }
    return moves
  }
  function search(position, depth, extension, alpha, beta, side, ply) {
    if (performance.now() > deadline) throw DEADLINE
    const key = positionKey(position), count = seen.get(key) || 0
    if (count >= 2 || Number(position.split(' ')[4]) >= 100) return 0
    const chess = new Chess(position, { skipValidation: true })
    if (chess.isInsufficientMaterial()) return 0
    const inCheck = chess.isCheck()
    let score = -Infinity
    if (depth <= 0) {
      score = side * evaluate(position)
      if (!extension) return chess.isStalemate() ? 0 : score
      if (!inCheck) {
        if (score >= beta) return score
        alpha = Math.max(alpha, score)
      } else score = -Infinity
    }
    let moves = legalMoves(position)
    if (!moves.length) return inCheck ? -MATE + ply : 0
    if (moves[0].san.endsWith('#')) return MATE - ply - 1
    if (depth <= 0 && !inCheck) moves = moves.filter(m => m.captured || m.promotion)
    seen.set(key, count + 1)
    try {
      for (const m of moves) {
        const next = -search(m.after, depth - 1, depth > 0 ? extension : extension - 1, -beta, -alpha, -side, ply + 1)
        score = Math.max(score, next)
        alpha = Math.max(alpha, next)
        if (alpha >= beta) break
      }
    } finally {
      if (count) seen.set(key, count); else seen.delete(key)
    }
    return score
  }
  let ordered = rootMoves.map(move => ({move, score: direction * evaluate(move.after) + Math.random() * settings.noise}))
    .sort((a,b) => b.score - a.score)
  let best = ordered[0].move
  for (let depth=1; depth <= settings.depth; depth++) {
    let alpha = -Infinity
    const nextOrder = []
    try {
      for (const {move} of ordered) {
        const value = -search(move.after, depth - 1, depth > 1 ? settings.extensions : 0, -Infinity, -alpha, -direction, 1)
        nextOrder.push({move, score: value})
        alpha = Math.max(alpha, value)
      }
    } catch (err) {
      if (err !== DEADLINE) throw err
      break
    }
    ordered = nextOrder.sort((a,b) => b.score - a.score)
    best = ordered[0].move
    if (alpha >= MATE - depth) break
  }
  return shortMove(best)
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = ({data}) => {
    try { self.postMessage(chooseMove(data.fen, data.level, data.previousPositions)) }
    catch { self.postMessage(null) }
  }
}
