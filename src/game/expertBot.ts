// The hard computer opponent's planner.
//
// It works on a compact copy of the position (typed arrays, values as bit masks):
// every candidate action is scored by a heuristic, the best few are played forward
// to the end of the bot's own next turn with a fast policy, and the action whose
// futures look best wins. On top of counting dice and line completions, the
// evaluation values "cornering" a number: a player with none of a value in their
// tray, and none of it on the board to move, cannot finish any line that lacks it.
import { canRerollOpponentDie, currentPlayer, isOnBoard, wouldMoveDieConflict, wouldPlaceDieConflict } from "./engine";
import { boxIndex } from "./geometry";
import { BOARD_SIZE, type Die, type GameState } from "./types";
import type { BotAction } from "./bot";

const N = BOARD_SIZE;
const W = N + 1;
const CELLS = N * N;
const FULL = (1 << W) - 2;

const PLACE = 0;
const MOVE = 1;
const REROLL = 2;
const OPP = 3;
const PASS = 7;

export type ExpertAction =
  | { t: typeof PLACE; v: number; c: number }
  | { t: typeof MOVE; from: number; to: number }
  | { t: typeof REROLL; vals: number[] }
  | { t: typeof OPP; q: number; v: number }
  | { t: typeof PASS };

type Rng = () => number;

const ROW = new Uint8Array(CELLS);
const COL = new Uint8Array(CELLS);
const BOX = new Uint8Array(CELLS);
for (let c = 0; c < CELLS; c += 1) {
  ROW[c] = (c / N) | 0;
  COL[c] = c % N;
  BOX[c] = boxIndex(ROW[c], COL[c]);
}

const CANDIDATES_KEPT = 8;
const PLAYOUTS = 3;
const REROLL_SAMPLES = 5;
const CORNER_WEIGHT = 1;
const WIN_VALUE = 250;
const FAST_PLACEMENTS = 24;
const FAST_MOVES = 16;
const PLAYOUT_ACTION_LIMIT = 400;

/** A position: `tray[p * W + v]` counts player p's unplaced dice showing v. */
export class ExpertState {
  readonly P: number;
  readonly oppReroll: boolean;
  readonly board = new Int8Array(CELLS);
  /** Dice the current player has already moved this turn, by space. */
  readonly moved = new Uint8Array(CELLS);
  readonly rowM = new Uint16Array(N);
  readonly colM = new Uint16Array(N);
  readonly boxM = new Uint16Array(N);
  readonly rowC = new Uint8Array(N);
  readonly colC = new Uint8Array(N);
  readonly boxC = new Uint8Array(N);
  readonly valC = new Uint8Array(W);
  readonly tray: Uint8Array;
  /** Opponent dice the current player has already re-rolled this turn, by value. */
  readonly locked: Uint8Array;
  readonly trayN: Uint8Array;
  cur = 0;
  credits = 1;
  turn = 1;
  winner = -1;
  over = false;

  constructor(P: number, oppReroll: boolean) {
    this.P = P;
    this.oppReroll = oppReroll;
    this.tray = new Uint8Array(P * W);
    this.locked = new Uint8Array(P * W);
    this.trayN = new Uint8Array(P);
  }

  copyFrom(o: ExpertState): this {
    this.board.set(o.board);
    this.moved.set(o.moved);
    this.rowM.set(o.rowM);
    this.colM.set(o.colM);
    this.boxM.set(o.boxM);
    this.rowC.set(o.rowC);
    this.colC.set(o.colC);
    this.boxC.set(o.boxC);
    this.valC.set(o.valC);
    this.tray.set(o.tray);
    this.locked.set(o.locked);
    this.trayN.set(o.trayN);
    this.cur = o.cur;
    this.credits = o.credits;
    this.turn = o.turn;
    this.winner = o.winner;
    this.over = o.over;
    return this;
  }
}

export function makeExpertRng(seed: number): Rng {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function addExpertDie(s: ExpertState, c: number, v: number): void {
  const bit = 1 << v;
  s.board[c] = v;
  s.rowM[ROW[c]] |= bit;
  s.colM[COL[c]] |= bit;
  s.boxM[BOX[c]] |= bit;
  s.rowC[ROW[c]] += 1;
  s.colC[COL[c]] += 1;
  s.boxC[BOX[c]] += 1;
  s.valC[v] += 1;
}

function removeDie(s: ExpertState, c: number): number {
  const v = s.board[c];
  const bit = ~(1 << v);
  s.board[c] = 0;
  s.moved[c] = 0;
  s.rowM[ROW[c]] &= bit;
  s.colM[COL[c]] &= bit;
  s.boxM[BOX[c]] &= bit;
  s.rowC[ROW[c]] -= 1;
  s.colC[COL[c]] -= 1;
  s.boxC[BOX[c]] -= 1;
  s.valC[v] -= 1;
  return v;
}

function nextTurn(s: ExpertState): void {
  s.cur = (s.cur + 1) % s.P;
  s.credits = 1;
  s.moved.fill(0);
  s.locked.fill(0);
  s.turn += 1;
}

function finish(s: ExpertState, bonus: number): void {
  s.credits += bonus - 1;
  if (s.trayN[s.cur] === 0) {
    s.winner = s.cur;
    s.over = true;
    return;
  }
  if (s.credits <= 0) nextTurn(s);
}

function canMove(s: ExpertState, from: number, to: number): boolean {
  if (s.board[from] === 0 || s.moved[from] || s.board[to] !== 0) return false;
  const bit = 1 << s.board[from];
  if (ROW[to] !== ROW[from] && (s.rowM[ROW[to]] & bit)) return false;
  if (COL[to] !== COL[from] && (s.colM[COL[to]] & bit)) return false;
  if (BOX[to] !== BOX[from] && (s.boxM[BOX[to]] & bit)) return false;
  return true;
}

function applyAction(s: ExpertState, a: ExpertAction, rng: Rng): void {
  const p = s.cur;
  switch (a.t) {
    case PLACE: {
      s.tray[p * W + a.v] -= 1;
      s.trayN[p] -= 1;
      addExpertDie(s, a.c, a.v);
      const bonus =
        (s.rowC[ROW[a.c]] === N ? 1 : 0) +
        (s.colC[COL[a.c]] === N ? 1 : 0) +
        (s.boxC[BOX[a.c]] === N ? 1 : 0) +
        (s.valC[a.v] === N ? 1 : 0);
      finish(s, bonus);
      return;
    }
    case MOVE: {
      const fr = ROW[a.from];
      const fc = COL[a.from];
      const fb = BOX[a.from];
      const v = removeDie(s, a.from);
      addExpertDie(s, a.to, v);
      s.moved[a.to] = 1;
      const tr = ROW[a.to];
      const tc = COL[a.to];
      const tb = BOX[a.to];
      const bonus =
        (tr !== fr && s.rowC[tr] === N ? 1 : 0) +
        (tc !== fc && s.colC[tc] === N ? 1 : 0) +
        (tb !== fb && s.boxC[tb] === N ? 1 : 0);
      finish(s, bonus);
      return;
    }
    case REROLL: {
      const vals = a.vals;
      for (let i = 0; i < vals.length; i += 1) s.tray[p * W + vals[i]] -= 1;
      for (let i = 0; i < vals.length; i += 1) s.tray[p * W + 1 + ((rng() * N) | 0)] += 1;
      finish(s, 0);
      return;
    }
    case OPP: {
      const w = 1 + ((rng() * N) | 0);
      s.tray[a.q * W + a.v] -= 1;
      s.tray[a.q * W + w] += 1;
      s.locked[a.q * W + w] += 1;
      finish(s, 0);
      return;
    }
    default:
      nextTurn(s);
  }
}

function trayMaskOf(s: ExpertState, p: number): number {
  let m = 0;
  for (let v = 1; v < W; v += 1) if (s.tray[p * W + v] > 0) m |= 1 << v;
  return m;
}

function freeMask(s: ExpertState, c: number): number {
  return FULL & ~(s.rowM[ROW[c]] | s.colM[COL[c]] | s.boxM[BOX[c]]);
}

function nearFullCount(s: ExpertState, c: number): number {
  return (s.rowC[ROW[c]] === N - 1 ? 1 : 0) + (s.colC[COL[c]] === N - 1 ? 1 : 0) + (s.boxC[BOX[c]] === N - 1 ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

const L = new Int32Array(W);
const tmask = new Int32Array(4);
const sc = new Float64Array(4);
const playN = new Int32Array(4);
const excl = new Int32Array(4);
const cont = new Int32Array(4);
const accM = new Int32Array(4);
const oneM = new Int32Array(4);
const lockS = new Float64Array(4);

/** How shut out of lines the opponents are, minus how shut out `me` is (in weighted lines). */
function cornerTerm(s: ExpertState, me: number): number {
  const P = s.P;
  let onBoard = 0;
  for (let v = 1; v < W; v += 1) if (s.valC[v] > 0) onBoard |= 1 << v;
  for (let p = 0; p < P; p += 1) {
    let a = onBoard;
    let one = 0;
    for (let v = 1; v < W; v += 1) {
      const k = s.tray[p * W + v];
      if (k > 0) {
        a |= 1 << v;
        if (k === 1 && s.valC[v] === 0) one |= 1 << v;
      }
    }
    accM[p] = a;
    oneM[p] = one;
    lockS[p] = 0;
  }
  for (let i = 0; i < N; i += 1) {
    for (let kind = 0; kind < 3; kind += 1) {
      const cnt = kind === 0 ? s.rowC[i] : kind === 1 ? s.colC[i] : s.boxC[i];
      if (cnt === N) continue;
      const missing = FULL & ~(kind === 0 ? s.rowM[i] : kind === 1 ? s.colM[i] : s.boxM[i]);
      const lw = 0.4 + (0.6 * cnt) / (N - 1); // nearly full lines matter most
      for (let p = 0; p < P; p += 1) {
        if (missing & ~accM[p]) lockS[p] += lw;
        else if (missing & oneM[p]) lockS[p] += 0.25 * lw; // a single copy is one re-roll from gone
      }
    }
  }
  // Hoarding only pays while there are other dice to place with the actions it earns.
  let lacking = 0;
  let theirs = 0;
  for (let o = 0; o < P; o += 1) {
    if (o === me) continue;
    lacking |= FULL & ~accM[o];
    theirs += lockS[o];
  }
  let other = s.trayN[me];
  for (let v = 1; v < W; v += 1) if ((lacking >> v) & 1) other -= s.tray[me * W + v];
  return Math.min(1, other / 3) * (theirs / (P - 1)) - lockS[me];
}

/**
 * Line-completing spaces are valued by who can really claim them: the player to
 * move (by placing, or by moving a matching board die in), or another player who
 * holds the only way to fill them.
 */
function evalState(s: ExpertState, me: number): number {
  if (s.over) return s.winner === me ? 1e6 : s.winner < 0 ? 0 : -1e6;
  const P = s.P;
  L.fill(0);
  excl.fill(0);
  cont.fill(0);
  const m = s.cur;
  let gainMover = 0;
  let onBoard = 0;
  for (let v = 1; v < W; v += 1) if (s.valC[v] > 0) onBoard |= 1 << v;
  for (let p = 0; p < P; p += 1) tmask[p] = trayMaskOf(s, p);
  for (let c = 0; c < CELLS; c += 1) {
    if (s.board[c] !== 0) continue;
    const free = freeMask(s, c);
    if (!free) continue;
    for (let v = 1; v < W; v += 1) if ((free >> v) & 1) L[v] += 1;
    const bonus = nearFullCount(s, c);
    if (!bonus) continue;
    const moverPlace = (tmask[m] & free) !== 0;
    const moveFill = (free & onBoard) !== 0;
    if (moverPlace) gainMover += bonus;
    else if (moveFill && bonus >= 2) gainMover += bonus - 1;
    for (let q = 0; q < P; q += 1) {
      if (q === m || !(tmask[q] & free)) continue;
      if (moverPlace || moveFill) cont[q] += bonus;
      else excl[q] += bonus;
    }
  }
  for (let v = 1; v < W; v += 1) {
    if (s.valC[v] !== N - 1 || L[v] === 0) continue;
    for (let p = 0; p < P; p += 1) {
      if (s.tray[p * W + v] === 0) continue;
      if (p === m) gainMover += 1;
      else cont[p] += 1;
    }
  }
  for (let p = 0; p < P; p += 1) {
    let play = 0;
    let mob = 0;
    for (let v = 1; v < W; v += 1) {
      const k = s.tray[p * W + v];
      if (k === 0) continue;
      play += Math.min(k, L[v], N - s.valC[v]);
      mob += Math.min(L[v], 4);
    }
    playN[p] = play;
    sc[p] = -10 * s.trayN[p] + 1.5 * play + 0.2 * mob;
  }
  const mine = sc[me] + (m === me ? 7 * s.credits + 2.5 * Math.min(gainMover, 4) : 4 * Math.min(excl[me], 4) + 0.5 * Math.min(cont[me], 2));
  let theirs = 0;
  let wsum = 0;
  for (let o = 0; o < P; o += 1) {
    if (o === me) continue;
    const dist = m === me ? ((o - me + P) % P) - 1 : (o - m + P) % P;
    const w = dist === 0 ? 1 : 0.6;
    const sure = o === m ? Math.min(gainMover, 4) : Math.min(excl[o], 4);
    let t = sc[o] + (o === m ? 3 * sure : (dist === 0 ? 4 : 2) * sure + 0.5 * Math.min(cont[o], 2));
    if (s.trayN[o] <= 1 + Math.min(sure, 1) && playN[o] >= s.trayN[o]) t += dist === 0 ? 30 : 12;
    theirs += w * t;
    wsum += w;
  }
  return mine - theirs / wsum + CORNER_WEIGHT * cornerTerm(s, me);
}

// ---------------------------------------------------------------------------
// Candidate actions
// ---------------------------------------------------------------------------

/** Every action worth considering on the bot's real turn. */
function genCandidates(s: ExpertState): ExpertAction[] {
  const p = s.cur;
  const out: ExpertAction[] = [];
  const tm = trayMaskOf(s, p);
  const empties: number[] = [];
  const legal = new Int32Array(W);
  let fish = false;
  for (let c = 0; c < CELLS; c += 1) {
    if (s.board[c] !== 0) continue;
    empties.push(c);
    const free = freeMask(s, c);
    if (!free) continue;
    // A space worth two or more actions that this tray cannot fill is worth rolling for.
    if (!(free & tm) && nearFullCount(s, c) >= 2) fish = true;
    for (let v = 1; v < W; v += 1) {
      if ((free >> v) & 1) {
        legal[v] += 1;
        if ((tm >> v) & 1) out.push({ t: PLACE, v, c });
      }
    }
  }
  for (let from = 0; from < CELLS; from += 1) {
    if (s.board[from] === 0 || s.moved[from]) continue;
    for (let i = 0; i < empties.length; i += 1) {
      if (canMove(s, from, empties[i])) out.push({ t: MOVE, from, to: empties[i] });
    }
  }
  // Shut out of a value entirely: rolling for it is worth considering.
  for (let v = 1; v < W; v += 1) if (s.valC[v] === 0 && s.tray[p * W + v] === 0) fish = true;
  const dead: number[] = [];
  const all: number[] = [];
  for (let v = 1; v < W; v += 1) {
    for (let k = s.tray[p * W + v]; k > 0; k -= 1) {
      all.push(v);
      if (legal[v] === 0) dead.push(v);
    }
  }
  if (dead.length > 0) {
    out.push({ t: REROLL, vals: dead });
    if (all.length > dead.length) out.push({ t: REROLL, vals: all });
  } else if (fish && all.length > 0) {
    out.push({ t: REROLL, vals: all });
  }
  if (s.oppReroll) {
    for (let q = 0; q < s.P; q += 1) {
      if (q === p) continue;
      for (let v = 1; v < W; v += 1) {
        if (legal[v] > 0 && s.tray[q * W + v] - s.locked[q * W + v] > 0) out.push({ t: OPP, q, v });
      }
    }
  }
  out.push({ t: PASS });
  return out;
}

function moveBonus(s: ExpertState, from: number, to: number): number {
  return (
    (ROW[to] !== ROW[from] && s.rowC[ROW[to]] === N - 1 ? 1 : 0) +
    (COL[to] !== COL[from] && s.colC[COL[to]] === N - 1 ? 1 : 0) +
    (BOX[to] !== BOX[from] && s.boxC[BOX[to]] === N - 1 ? 1 : 0)
  );
}

/**
 * A trimmed list for the simulated turns: placements, moves that complete a line
 * (those are free actions), tray fixes, and the re-rolls that stop a near-winner
 * or take away a number.
 */
function genFast(s: ExpertState, rng: Rng): ExpertAction[] {
  const p = s.cur;
  const out: ExpertAction[] = [];
  const tm = trayMaskOf(s, p);
  const legal = new Int32Array(W);
  const bonusCells: number[] = [];
  const plain: ExpertAction[] = [];
  let union = 0;
  for (let c = 0; c < CELLS; c += 1) {
    if (s.board[c] !== 0) continue;
    const nearFull = nearFullCount(s, c) > 0;
    if (nearFull) bonusCells.push(c);
    const free = freeMask(s, c);
    if (!free) continue;
    union |= free;
    for (let v = 1; v < W; v += 1) {
      if ((free >> v) & 1) {
        legal[v] += 1;
        if ((tm >> v) & 1) (nearFull ? out : plain).push({ t: PLACE, v, c });
      }
    }
  }
  if (plain.length > FAST_PLACEMENTS) {
    for (let i = 0; i < FAST_PLACEMENTS; i += 1) {
      const j = i + ((rng() * (plain.length - i)) | 0);
      const tmp = plain[i];
      plain[i] = plain[j];
      plain[j] = tmp;
    }
    plain.length = FAST_PLACEMENTS;
  }
  for (let i = 0; i < plain.length; i += 1) out.push(plain[i]);

  const moves: ExpertAction[] = [];
  for (let i = 0; i < bonusCells.length; i += 1) {
    const to = bonusCells[i];
    for (let from = 0; from < CELLS; from += 1) {
      if (s.board[from] !== 0 && !s.moved[from] && canMove(s, from, to) && moveBonus(s, from, to) > 0) {
        moves.push({ t: MOVE, from, to });
      }
    }
  }
  if (union === 0 && moves.length === 0) {
    // Dead board: any legal move may reopen it.
    for (let from = 0; from < CELLS; from += 1) {
      if (s.board[from] === 0 || s.moved[from]) continue;
      for (let to = 0; to < CELLS; to += 1) if (s.board[to] === 0 && canMove(s, from, to)) moves.push({ t: MOVE, from, to });
    }
  }
  if (moves.length > FAST_MOVES) {
    for (let i = 0; i < FAST_MOVES; i += 1) {
      const j = i + ((rng() * (moves.length - i)) | 0);
      const tmp = moves[i];
      moves[i] = moves[j];
      moves[j] = tmp;
    }
    moves.length = FAST_MOVES;
  }
  for (let i = 0; i < moves.length; i += 1) out.push(moves[i]);

  const dead: number[] = [];
  for (let v = 1; v < W; v += 1) if (legal[v] === 0) for (let k = s.tray[p * W + v]; k > 0; k -= 1) dead.push(v);
  if (dead.length > 0 && union !== 0) out.push({ t: REROLL, vals: dead });

  const q = (p + 1) % s.P;
  if (s.oppReroll) {
    if (s.trayN[q] <= 2) {
      // The next player is close to winning: any die they could place is worth re-rolling.
      for (let v = 1; v < W; v += 1) {
        if (legal[v] > 0 && s.tray[q * W + v] - s.locked[q * W + v] > 0) out.push({ t: OPP, q, v });
      }
    } else {
      // Re-rolling the next player's only copy of a value that is not on the board shuts them out of it.
      for (let v = 1; v < W; v += 1) {
        if (s.valC[v] === 0 && s.tray[q * W + v] === 1 && s.locked[q * W + v] === 0) out.push({ t: OPP, q, v });
      }
    }
  }
  let lacks = false;
  for (let v = 1; v < W; v += 1) if (s.valC[v] === 0 && s.tray[p * W + v] === 0) lacks = true;
  if (lacks && dead.length === 0) {
    const all: number[] = [];
    for (let v = 1; v < W; v += 1) for (let k = s.tray[p * W + v]; k > 0; k -= 1) all.push(v);
    if (all.length > 0) out.push({ t: REROLL, vals: all });
  }
  if (out.length === 0) out.push({ t: PASS });
  return out;
}

function scoreCandidates(s: ExpertState, cands: ExpertAction[], rng: Rng, tmp: ExpertState): Float64Array {
  const me = s.cur;
  const scores = new Float64Array(cands.length);
  for (let i = 0; i < cands.length; i += 1) {
    const a = cands[i];
    const reps = a.t === REROLL || a.t === OPP ? REROLL_SAMPLES : 1;
    let sum = 0;
    for (let k = 0; k < reps; k += 1) {
      tmp.copyFrom(s);
      applyAction(tmp, a, rng);
      sum += evalState(tmp, me);
    }
    scores[i] = sum / reps + rng() * 1e-3;
  }
  return scores;
}

// ---------------------------------------------------------------------------
// The planner
// ---------------------------------------------------------------------------

function fastStep(st: ExpertState, rng: Rng, tmp: ExpertState): ExpertAction {
  const cands = genFast(st, rng);
  if (cands.length === 1) return cands[0];
  const scores = scoreCandidates(st, cands, rng, tmp);
  let best = 0;
  for (let i = 1; i < cands.length; i += 1) if (scores[i] > scores[best]) best = i;
  return cands[best];
}

/** Picks an action for the player to move. `rng` only drives the planner's own dice samples. */
export function chooseExpertStateAction(s: ExpertState, rng: Rng): ExpertAction {
  const tmp = new ExpertState(s.P, s.oppReroll);
  const sim = new ExpertState(s.P, s.oppReroll);
  const me = s.cur;
  const cands = genCandidates(s);
  if (cands.length === 1) return cands[0];
  const scores = scoreCandidates(s, cands, rng, tmp);
  const order = Array.from(cands.keys()).sort((x, y) => scores[y] - scores[x]);
  if (scores[order[0]] >= 1e5) return cands[order[0]]; // immediate win
  // Keep the best few, plus one of each kind of action that missed the cut.
  const chosen = order.slice(0, CANDIDATES_KEPT);
  const typeCount = new Map<number, number>();
  for (const i of chosen) typeCount.set(cands[i].t, (typeCount.get(cands[i].t) ?? 0) + 1);
  for (const i of order.slice(CANDIDATES_KEPT)) {
    const t = cands[i].t;
    const n = typeCount.get(t) ?? 0;
    if (t === PASS || n >= (t === OPP ? 2 : 1)) continue;
    typeCount.set(t, n + 1);
    chosen.push(i);
  }
  // Play each one forward to the end of this player's next turn.
  const target = s.turn + s.P + 1;
  let bestA = cands[chosen[0]];
  let bestV = -Infinity;
  // Common random numbers: every candidate sees the same dice in playout k.
  const base = (rng() * 4294967296) >>> 0;
  for (const i of chosen) {
    let sum = 0;
    for (let k = 0; k < PLAYOUTS; k += 1) {
      const crn = makeExpertRng(base + k * 7919 + 1);
      sim.copyFrom(s);
      applyAction(sim, cands[i], crn);
      let guard = 0;
      while (!sim.over && sim.turn < target && guard < PLAYOUT_ACTION_LIMIT) {
        guard += 1;
        applyAction(sim, fastStep(sim, crn, tmp), crn);
      }
      sum += sim.over ? (sim.winner === me ? WIN_VALUE : sim.winner < 0 ? 0 : -WIN_VALUE) : evalState(sim, me);
    }
    const v = sum / PLAYOUTS + scores[i] * 0.02;
    if (v > bestV) {
      bestV = v;
      bestA = cands[i];
    }
  }
  return bestA;
}

// ---------------------------------------------------------------------------
// Bridge to the game engine
// ---------------------------------------------------------------------------

function toExpertState(state: GameState): ExpertState | null {
  if (state.phase !== "playing" || state.actionCredits <= 0) return null;
  const P = state.players.length;
  if (P < 2 || P > 4) return null;
  const seat = new Map(state.players.map((player, index) => [player.id, index]));
  const s = new ExpertState(P, state.opponentRerollEnabled);
  const cellOf = new Map<string, number>();
  for (const die of state.dice) {
    const owner = seat.get(die.ownerId);
    if (owner === undefined || die.value < 1 || die.value > N) return null;
    if (isOnBoard(die)) {
      const c = (die.row as number) * N + (die.col as number);
      // A doubled space or a rule conflict is not a position this planner understands.
      if (s.board[c] !== 0 || !(freeMask(s, c) & (1 << die.value))) return null;
      addExpertDie(s, c, die.value);
      cellOf.set(die.id, c);
    } else {
      s.tray[owner * W + die.value] += 1;
      s.trayN[owner] += 1;
    }
  }
  s.cur = state.currentPlayerIndex;
  s.credits = state.actionCredits;
  s.turn = state.turnNumber;
  if (s.trayN[s.cur] === 0) return null;
  const playerId = currentPlayer(state).id;
  for (const change of state.boardChanges ?? []) {
    if (change.type !== "move" || change.playerId !== playerId || change.turnNumber !== state.turnNumber) continue;
    const c = cellOf.get(change.dieId);
    if (c !== undefined) s.moved[c] = 1;
  }
  for (const reroll of state.opponentRerolls ?? []) {
    if (reroll.playerId !== playerId || reroll.turnNumber !== state.turnNumber) continue;
    const die = state.dice.find((candidate) => candidate.id === reroll.dieId);
    const owner = die ? seat.get(die.ownerId) : undefined;
    if (die && owner !== undefined && owner !== s.cur && !isOnBoard(die)) s.locked[owner * W + die.value] += 1;
  }
  return s;
}

function toBotAction(state: GameState, a: ExpertAction): BotAction | null {
  const playerId = currentPlayer(state).id;
  const inTray = (ownerId: string, value: number) => (die: Die) => die.ownerId === ownerId && !isOnBoard(die) && die.value === value;
  switch (a.t) {
    case PLACE: {
      const die = state.dice.find(inTray(playerId, a.v));
      const row = ROW[a.c];
      const col = COL[a.c];
      if (!die || wouldPlaceDieConflict(state, die.id, row, col)) return null;
      return { type: "place", dieId: die.id, row, col };
    }
    case MOVE: {
      const die = state.dice.find((candidate) => candidate.row === ROW[a.from] && candidate.col === COL[a.from]);
      const row = ROW[a.to];
      const col = COL[a.to];
      if (!die || wouldMoveDieConflict(state, die.id, row, col)) return null;
      return { type: "move", dieId: die.id, row, col };
    }
    case REROLL: {
      const need = new Int32Array(W);
      for (const v of a.vals) need[v] += 1;
      const dieIds: string[] = [];
      for (const die of state.dice) {
        if (die.ownerId === playerId && !isOnBoard(die) && need[die.value] > 0) {
          need[die.value] -= 1;
          dieIds.push(die.id);
        }
      }
      if (dieIds.length !== a.vals.length || dieIds.length === 0) return null;
      return { type: "reroll", dieIds: dieIds.sort((left, right) => left.localeCompare(right)) };
    }
    case OPP: {
      const ownerId = state.players[a.q]?.id;
      const die = ownerId === undefined
        ? undefined
        : state.dice.find((candidate) => inTray(ownerId, a.v)(candidate) && canRerollOpponentDie(state, candidate.id));
      return die ? { type: "reroll", dieIds: [die.id] } : null;
    }
    default:
      return { type: "pass" };
  }
}

/**
 * Chooses the hard bot's action, or returns null when the position is one the
 * planner does not model (the caller then falls back to the search bot).
 * `seed` only drives the planner's imagined dice; it never reads the game's own.
 */
export function chooseExpertAction(state: GameState, seed: number): BotAction | null {
  const s = toExpertState(state);
  if (!s) return null;
  return toBotAction(state, chooseExpertStateAction(s, makeExpertRng(seed)));
}
