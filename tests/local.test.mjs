import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Chess} from 'chess.js'
import {clockAt, endLocal, moveLocal, newGame, tickLocal} from '../src/pond/local.js'
import {chooseMove} from '../src/pond/bot.worker.js'

const play = (state, moves) => moves.reduce((game, move) => moveLocal(game, move, game.timestamp + 1), state)

test('the first move starts the clock, increments apply only to completed moves, and elapsed wall time survives reload', () => {
  const start = newGame({timeMs: 15_000, incrementMs: 2000}, 100)
  assert.equal(clockAt(start, 90_100).whiteMs, 15_000)
  const first = moveLocal(start, {from:'e2',to:'e4'}, 90_100)
  assert.deepEqual(first.clock, {initialMs:15_000, incrementMs:2000, active:'b', running:true, whiteMs:17_000, blackMs:15_000})
  const restored = JSON.parse(JSON.stringify(first))
  assert.equal(clockAt(restored, 96_600).blackMs, 8500)
  assert.strictEqual(moveLocal(restored,{from:'h8',to:'b2'},96_600), restored)
  assert.strictEqual(tickLocal(restored, 96_600), restored)
  const second = moveLocal(restored,'e5',96_600)
  assert.equal(second.clock.blackMs, 10_500)
  const flagged = moveLocal(second, 'Nf3', 113_600)
  assert.equal(flagged.result, '0-1')
  assert.equal(flagged.reason, 'timeout')
  assert.equal(flagged.moves.length, 2)
  assert.equal(clockAt(flagged, 150_000).whiteMs, 0)
  assert.match(flagged.pgn, /1\. e4 e5 0-1$/)
  assert.strictEqual(endLocal(flagged,'draw','w',150_000), flagged)
})

test('repetition survives serialization, checkmate exports the game result, and ended games reject moves', () => {
  let repeated = play(newGame({}, 1), ['Nf3','Nf6','Ng1','Ng8'])
  repeated = play(JSON.parse(JSON.stringify(repeated)), ['Nf3','Nf6','Ng1','Ng8'])
  assert.equal(repeated.result, '1/2-1/2')
  assert.equal(repeated.reason, 'threefold repetition')
  const mate = play(newGame({}, 1), ['f3','e5','g4','Qh4#'])
  assert.equal(mate.reason,'checkmate')
  assert.equal(mate.result,'0-1')
  assert.strictEqual(moveLocal(mate,'Nc3',24), mate)
  assert.match(mate.pgn,/Qh4# 0-1$/)
})

test('promotion offers all four pieces, captures en passant appear in the record, and castling moves both pieces', () => {
  const edge = newGame({fen:'7k/P7/8/8/8/8/7p/K7 w - - 0 1'},0)
  assert.strictEqual(moveLocal(edge,{from:'a7',to:'a8'},1),edge)
  for (const promotion of ['q','r','b','n']) {
    const promoted = moveLocal(edge,{from:'a7',to:'a8',promotion},1)
    assert.equal(new Chess(promoted.fen).get('a8').type,promotion)
    assert.equal(promoted.moves[0].promotion,promotion)
  }
  const ep = play(newGame({},0),['e4','a6','e5','d5','exd6'])
  assert.equal(ep.moves.at(-1).captured,'p')
  assert.equal(new Chess(ep.fen).get('d5'),undefined)
  const castle = play(newGame({},0),['e4','e5','Nf3','Nc6','Bc4','Nf6','O-O'])
  const board = new Chess(castle.fen)
  assert.equal(board.get('g1').type,'k')
  assert.equal(board.get('f1').type,'r')
})

test('stalemate, insufficient material, the fifty-move rule and resignation have distinct results', () => {
  assert.equal(newGame({fen:'7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'}).reason,'stalemate')
  assert.equal(newGame({fen:'7k/8/8/8/8/8/8/K7 w - - 0 1'}).reason,'insufficient material')
  assert.equal(moveLocal(newGame({fen:'7k/8/8/8/8/8/R7/K7 w - - 99 50'}), 'Rb2').reason,'fifty-move rule')
  const whiteResigned = endLocal(newGame({}, 0),'resign','w', 10)
  assert.equal(whiteResigned.result,'0-1')
  assert.match(whiteResigned.pgn,/0-1$/)
})

test('flagging draws if the other side has a bare king and there was no previous draw by material', () => {
  let game = newGame({timeMs:1000,fen:'7k/8/8/8/8/8/R7/K7 b - - 0 1'},0)
  game = moveLocal(game,'Kg8',1)
  assert.equal(tickLocal(game,1001).result,'1/2-1/2')
})

test('each bot level recognizes a forced mate and stops when a position is terminal', () => {
  const mate = new Chess()
  for (const san of ['f3','e5','g4']) mate.move(san)
  for (const level of ['easy','medium','hard']) assert.deepEqual(chooseMove(mate.fen(),level),{from:'d8',to:'h4'})
  mate.move('Qh4#')
  assert.equal(chooseMove(mate.fen(),'hard'),null)
  assert.equal(chooseMove('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1','hard'),null)
})

test('bot plays legal opening replies and spots an undefended queen in an unfamiliar position', () => {
  const opening = new Chess()
  const first = chooseMove(opening.fen(),'medium')
  opening.move(first)
  assert.doesNotThrow(() => opening.move(chooseMove(opening.fen(),'hard')))
  assert.deepEqual(chooseMove('4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1','medium'), {from:'d2',to:'d5'})
})
