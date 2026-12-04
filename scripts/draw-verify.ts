/**
 * Checks draw detection in both directions, using only the engine's public
 * rules (wouldMoveDieConflict / wouldPlaceDieConflict / moveDie / placeDie)
 * rather than the detector's own board search.
 *
 *   npx tsx scripts/draw-verify.ts [synthetic=3000] [botGames=60]
 *
 * For every "nothing fits right now" position, whatever dice the players hold:
 *  - exhaustively search all move sequences with the engine's legality checks;
 *  - if a rescue exists, isDrawPosition must be false, and the rescue is then
 *    actually played out move by move until a die is placed;
 *  - if no rescue exists, isDrawPosition must be true.
 */
import { runBotTurn } from "../src/game/bot";
import {
  currentPlayer, detectConflicts, endAction, isDrawPosition, moveDie, newGame, offBoardDice, placeDie,
  remainingDiceCount, wouldMoveDieConflict, wouldPlaceDieConflict
} from "../src/game/engine";
import { BOARD_SIZE, DICE_VALUES, type BotDifficulty, type DiceValue, type GameState } from "../src/game/types";

type Move = { dieId: string; row: number; col: number };
type Rescue = { moves: Move[]; row: number; col: number; value: DiceValue };

const syntheticTarget = Number(process.argv[2] ?? 3000);
const botGames = Number(process.argv[3] ?? 60);
let seed = 20261202;
const random = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const copy = (state: GameState): GameState => ({ ...state, dice: state.dice.map((die) => ({ ...die })) });
const boardKey = (state: GameState): string => {
  const cells = new Array<number>(BOARD_SIZE * BOARD_SIZE).fill(0);
  state.dice.forEach((die) => { if (die.row !== null && die.col !== null) cells[die.row * BOARD_SIZE + die.col] = die.value; });
  return cells.join("");
};
const boardRows = (state: GameState): string[] =>
  (boardKey(state).replace(/0/g, ".").match(/.{6}/g) ?? []);
const emptyCells = (state: GameState): Array<[number, number]> => {
  const taken = new Set(state.dice.filter((die) => die.row !== null).map((die) => `${die.row}:${die.col}`));
  const cells: Array<[number, number]> = [];
  for (let row = 0; row < BOARD_SIZE; row += 1) for (let col = 0; col < BOARD_SIZE; col += 1) if (!taken.has(`${row}:${col}`)) cells.push([row, col]);
  return cells;
};

/** A space and value that the engine would accept right now, if any. */
function placementNow(state: GameState): { row: number; col: number; value: DiceValue } | undefined {
  const probe = copy(state);
  const trayDie = probe.dice.find((die) => die.row === null);
  if (!trayDie) return undefined;
  for (const [row, col] of emptyCells(probe)) {
    for (const value of DICE_VALUES) {
      trayDie.value = value;
      if (!wouldPlaceDieConflict(probe, trayDie.id, row, col)) return { row, col, value };
    }
  }
  return undefined;
}

function legalMoves(state: GameState): Move[] {
  const moves: Move[] = [];
  const cells = emptyCells(state);
  state.dice.forEach((die) => {
    if (die.row === null) return;
    cells.forEach(([row, col]) => { if (!wouldMoveDieConflict(state, die.id, row, col)) moves.push({ dieId: die.id, row, col }); });
  });
  return moves;
}

/** Exhaustive breadth-first search over every legal move sequence. */
function findRescue(start: GameState): { rescue?: Rescue; explored: number } {
  const seen = new Set([boardKey(start)]);
  const queue: Array<{ state: GameState; moves: Move[] }> = [{ state: copy(start), moves: [] }];
  for (let head = 0; head < queue.length; head += 1) {
    const { state, moves } = queue[head];
    const placement = placementNow(state);
    if (placement) return { rescue: { moves, ...placement }, explored: seen.size };
    for (const move of legalMoves(state)) {
      const next = copy(state);
      const die = next.dice.find((candidate) => candidate.id === move.dieId)!;
      die.row = move.row;
      die.col = move.col;
      const key = boardKey(next);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state: next, moves: [...moves, move] });
    }
  }
  return { explored: seen.size };
}

/** Plays the rescue through the real engine; returns an error string or undefined on a win. */
function playRescue(start: GameState, rescue: Rescue): string | undefined {
  let state = start;
  for (const move of rescue.moves) {
    let next = moveDie(state, move.dieId, move.row, move.col);
    let die = next.dice.find((candidate) => candidate.id === move.dieId)!;
    if (die.row !== move.row || die.col !== move.col) {
      // Same die twice in one combo turn: hand the turn over and retry.
      next = moveDie(endAction(state), move.dieId, move.row, move.col);
      die = next.dice.find((candidate) => candidate.id === move.dieId)!;
    }
    if (die.row !== move.row || die.col !== move.col) return `engine refused move: ${next.message}`;
    if (next.phase !== "playing") return `game left "playing" mid-rescue: ${next.phase}`;
    state = next;
  }
  const player = currentPlayer(state);
  const ready = copy(state);
  const [trayDie] = offBoardDice(ready, player.id);
  trayDie.value = rescue.value; // stands in for rerolling until this value comes up
  const placed = placeDie(ready, trayDie.id, rescue.row, rescue.col);
  const landed = placed.dice.find((die) => die.id === trayDie.id)!;
  if (landed.row !== rescue.row || landed.col !== rescue.col) return `engine refused the placement: ${placed.message}`;
  const lastDie = remainingDiceCount(ready, player.id) === 1;
  if (lastDie && (placed.phase !== "won" || placed.winnerId !== player.id)) return `placing the last die did not win: ${placed.phase}`;
  return undefined;
}

const stats = { blocked: 0, rescued: 0, draws: 0, failures: 0, longestRescue: 0, largestSearch: 0 };
let longestExample: { rows: string[]; rescue: Rescue } | undefined;
const rescueLengths = new Map<number, number>();

function check(label: string, state: GameState): void {
  if (detectConflicts(state).length > 0) throw new Error(`${label}: test position has conflicts`);
  if (placementNow(state)) return;
  stats.blocked += 1;
  const { rescue, explored } = findRescue(state);
  stats.largestSearch = Math.max(stats.largestSearch, explored);
  const calledDraw = isDrawPosition(state);
  if (rescue) {
    stats.rescued += 1;
    rescueLengths.set(rescue.moves.length, (rescueLengths.get(rescue.moves.length) ?? 0) + 1);
    if (rescue.moves.length > stats.longestRescue) {
      stats.longestRescue = rescue.moves.length;
      longestExample = { rows: boardRows(state), rescue };
    }
    if (calledDraw) { stats.failures += 1; console.log(`FAIL ${label}: called a draw but a rescue exists\n  ${boardRows(state).join("\n  ")}`); }
    const error = playRescue(state, rescue);
    if (error) { stats.failures += 1; console.log(`FAIL ${label}: ${error}\n  ${boardRows(state).join("\n  ")}`); }
  } else {
    stats.draws += 1;
    if (!calledDraw) { stats.failures += 1; console.log(`FAIL ${label}: no rescue exists but not called a draw\n  ${boardRows(state).join("\n  ")}`); }
  }
}

function gameFromRows(rows: string[]): GameState {
  const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "verify" });
  const used = [0, 0];
  rows.forEach((line, row) => [...line].forEach((cell, col) => {
    if (cell === ".") return;
    const owner = used[1] <= used[0] ? 1 : 0;
    const die = game.dice.filter((candidate) => candidate.ownerId === `p${owner + 1}`)[used[owner]];
    used[owner] += 1;
    die.value = Number(cell) as DiceValue;
    die.row = row;
    die.col = col;
  }));
  return game;
}

// Synthetic: scramble solved boards with legal moves, then also with arbitrary
// conflict-free reshuffles so genuinely deadlocked boards show up too.
const SOLVED = ["142536", "253614", "361425", "415263", "526341", "634152"];
if (detectConflicts(gameFromRows(SOLVED)).length > 0) throw new Error("SOLVED board has conflicts");
let synthetic = 0;
while (synthetic < syntheticTarget) {
  const relabel = [...DICE_VALUES].sort(() => random() - 0.5);
  const rows = SOLVED.map((line) => [...line].map((cell) => String(relabel[Number(cell) - 1])));
  const first = Math.floor(random() * 36);
  let second = Math.floor(random() * 36);
  while (second === first) second = Math.floor(random() * 36);
  [first, second].forEach((cell) => { rows[Math.floor(cell / 6)][cell % 6] = "."; });
  let state = gameFromRows(rows.map((line) => line.join("")));
  const steps = 5 + Math.floor(random() * 40);
  for (let step = 0; step < steps; step += 1) {
    const moves = legalMoves(state);
    if (moves.length === 0) break;
    const move = moves[Math.floor(random() * moves.length)];
    const die = state.dice.find((candidate) => candidate.id === move.dieId)!;
    die.row = move.row;
    die.col = move.col;
    if (!placementNow(state)) { check(`synthetic-${synthetic}`, copy(state)); synthetic += 1; }
  }
  // Rewrite one board die to a different conflict-free value: leaves the solved
  // family, which is where real deadlocks come from.
  const boardDice = state.dice.filter((die) => die.row !== null);
  const target = boardDice[Math.floor(random() * boardDice.length)];
  const row = target.row as number;
  const col = target.col as number;
  target.row = null;
  target.col = null;
  const options = DICE_VALUES.filter((value) => { target.value = value; return !wouldPlaceDieConflict(state, target.id, row, col); });
  if (options.length > 0) target.value = options[Math.floor(random() * options.length)];
  target.row = row;
  target.col = col;
  if (options.length > 0 && !placementNow(state)) { check(`synthetic-mutated-${synthetic}`, copy(state)); synthetic += 1; }
}
const syntheticStats = { ...stats };

// Natural: positions bots actually reach.
const difficulties: BotDifficulty[] = ["very-easy", "easy", "medium", "hard"];
let naturalChecked = 0;
for (let index = 0; index < botGames; index += 1) {
  let state = newGame({
    playerCount: 2, seed: `draw-sim-${index}`, skipOpeningRoll: true,
    playerControllers: [
      { kind: "bot", difficulty: difficulties[index % 4] },
      { kind: "bot", difficulty: difficulties[Math.floor(index / 4) % 4] }
    ]
  });
  const seenBoards = new Set<string>();
  while (state.phase === "playing" && state.turnNumber <= 400) {
    const before = state;
    state = runBotTurn(state).state;
    if (state.phase === "won") continue;
    // Late game only: with many empty spaces something always fits.
    if (state.dice.filter((die) => die.row === null).length > 8) continue;
    const probe: GameState = state.phase === "draw" ? { ...copy(state), phase: "playing", actionCredits: 1 } : copy(state);
    if (seenBoards.has(boardKey(probe))) continue;
    seenBoards.add(boardKey(probe));
    const blockedBefore = stats.blocked;
    check(`bot-game-${index}-turn-${before.turnNumber}`, probe);
    naturalChecked += stats.blocked - blockedBefore;
  }
}

console.log("synthetic blocked positions:", syntheticStats.blocked, "| rescuable:", syntheticStats.rescued, "| true draws:", syntheticStats.draws);
console.log("bot-game blocked positions:", naturalChecked, "| rescuable:", stats.rescued - syntheticStats.rescued, "| true draws:", stats.draws - syntheticStats.draws);
console.log("rescue length (moves) -> count:", Object.fromEntries([...rescueLengths].sort((a, b) => a[0] - b[0])));
console.log("largest search:", stats.largestSearch, "board layouts");
if (longestExample) {
  console.log(`longest rescue (${longestExample.rescue.moves.length} moves, then place a ${longestExample.rescue.value} at row ${longestExample.rescue.row + 1}, col ${longestExample.rescue.col + 1}):\n  ${longestExample.rows.join("\n  ")}`);
  console.log("  moves:", longestExample.rescue.moves.map((move) => `${move.dieId}->r${move.row + 1}c${move.col + 1}`).join(", "));
}
console.log(stats.failures === 0 ? "all checks passed" : `${stats.failures} check(s) FAILED`);
process.exit(stats.failures === 0 ? 0 : 1);
