/**
 * Plays bot-vs-bot games and reports how they end, to exercise draw detection.
 *
 *   npx tsx scripts/draw-sim.ts [games=200] [maxTurns=400]
 *
 * Every draw is cross-checked with random move playouts that must never open
 * a playable space, and every "all players on their last die" position that
 * is NOT called a draw must have a reachable placement.
 */
import { applyBotAction, legalBotActions, runBotTurn } from "../src/game/bot";
import { isDrawPosition, newGame, remainingDiceCount } from "../src/game/engine";
import { BOARD_SIZE, type BotDifficulty, type GameState } from "../src/game/types";

const games = Number(process.argv[2] ?? 200);
const maxTurns = Number(process.argv[3] ?? 400);
const difficulties: BotDifficulty[] = ["very-easy", "easy", "medium", "hard"];
const outcomes: Record<string, number> = { won: 0, draw: 0, "turn-cap": 0 };
const draws: Array<{ seed: string; turn: number; board: string[] }> = [];
let lastDiePositions = 0;
let failures = 0;

function boardRows(state: GameState): string[] {
  const rows = Array.from({ length: BOARD_SIZE }, () => new Array<string>(BOARD_SIZE).fill("."));
  state.dice.forEach((die) => {
    if (die.row !== null && die.col !== null) rows[die.row][die.col] = String(die.value);
  });
  return rows.map((row) => row.join(""));
}

function allOnLastDie(state: GameState): boolean {
  return state.players.every((player) => remainingDiceCount(state, player.id) === 1);
}

/** Independent check: random legal moves/placements must never place a die from a drawn board. */
function randomPlayoutFindsPlacement(drawn: GameState, attempts: number, depth: number): boolean {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let state: GameState = { ...drawn, phase: "playing", actionCredits: 1 };
    for (let step = 0; step < depth; step += 1) {
      const actions = legalBotActions(state);
      if (actions.some((action) => action.type === "place")) return true;
      const moves = actions.filter((action) => action.type === "move");
      if (moves.length === 0) break;
      const next = applyBotAction(state, moves[Math.floor(random() * moves.length)]);
      state = { ...next, phase: "playing", actionCredits: 1 };
    }
  }
  return false;
}

for (let index = 0; index < games; index += 1) {
  const seed = `draw-sim-${index}`;
  const first = difficulties[index % difficulties.length];
  const second = difficulties[Math.floor(index / difficulties.length) % difficulties.length];
  let state = newGame({
    playerCount: 2,
    seed,
    skipOpeningRoll: true,
    playerControllers: [{ kind: "bot", difficulty: first }, { kind: "bot", difficulty: second }]
  });

  while (state.phase === "playing" && state.turnNumber <= maxTurns) {
    if (allOnLastDie(state)) {
      lastDiePositions += 1;
      if (isDrawPosition(state)) {
        failures += 1;
        console.log(`FAIL ${seed}: still playing in a drawn position at turn ${state.turnNumber}`);
      }
    }
    state = runBotTurn(state).state;
  }

  if (state.phase === "draw") {
    outcomes.draw += 1;
    draws.push({ seed, turn: state.turnNumber, board: boardRows(state) });
    if (!allOnLastDie(state)) {
      failures += 1;
      console.log(`FAIL ${seed}: draw declared without every player on their last die`);
    }
    if (randomPlayoutFindsPlacement(state, 300, 60)) {
      failures += 1;
      console.log(`FAIL ${seed}: a placement was reachable from a declared draw`);
    }
  } else if (state.phase === "won") {
    outcomes.won += 1;
  } else {
    outcomes["turn-cap"] += 1;
  }
}

console.log(`games: ${games}`, outcomes);
console.log(`last-die positions seen while still playing: ${lastDiePositions}`);
draws.forEach((draw) => console.log(`draw ${draw.seed} turn ${draw.turn}\n  ${draw.board.join("\n  ")}`));
console.log(failures === 0 ? "all checks passed" : `${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
