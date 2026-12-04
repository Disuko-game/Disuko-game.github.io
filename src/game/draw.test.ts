import { describe, expect, it } from "vitest";
import { legalBotActions, runBotTurn } from "./bot";
import {
  currentPlayer,
  detectConflicts,
  endAction,
  getDieAt,
  isDrawPosition,
  isGameOver,
  moveDie,
  newGame,
  offBoardDice,
  placeDie,
  remainingDiceCount,
  rerollDice,
  restoreGame,
  serializeGame
} from "./engine";
import type { DiceValue, GameState } from "./types";

// Deadlocks reached by bot-vs-bot games in scripts/draw-sim.ts.
const DRAWN_BOARDS = [
  ["641253", "1564.2", "235.64", "412536", "364125", "523641"],
  ["245.16", ".63425", "516234", "124653", "652341", "431562"],
  ["234615", "512364", "465123", "6234.1", "341256", "1.6542"]
];

// Nothing fits either space right now, but moving dice opens one.
const BLOCKED_BUT_PLAYABLE = [".32465", "146523", "6513.4", "314256", "425631", "563142"];

// Four empty spaces, none of which can ever take a die.
const DEADLOCK_WITH_FOUR_SPACES = ["564213", "43615.", ".13524", "6.5342", "142635", "25146."];

const SOLVED = ["142536", "253614", "361425", "415263", "526341", "634152"];

/** Builds a two-player game from board rows ("." is empty); leftover dice stay in the trays. */
function gameFromRows(rows: string[]): GameState {
  const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "draw-fixture" });
  const used = [0, 0];

  rows.forEach((line, row) => {
    [...line].forEach((cell, col) => {
      if (cell === ".") return;
      const owner = used[1] <= used[0] ? 1 : 0;
      const die = game.dice.filter((candidate) => candidate.ownerId === `p${owner + 1}`)[used[owner]];
      used[owner] += 1;
      die.value = Number(cell) as DiceValue;
      die.row = row;
      die.col = col;
    });
  });

  return game;
}

function withoutDieAt(rows: string[], row: number, col: number): string[] {
  return rows.map((line, index) => (index === row ? `${line.slice(0, col)}.${line.slice(col + 1)}` : line));
}

describe("Disuko draw detection", () => {
  it.each(DRAWN_BOARDS)("recognises a deadlocked last-die board %#", (...rows) => {
    const game = gameFromRows(rows);

    expect(detectConflicts(game)).toEqual([]);
    expect(game.players.map((player) => remainingDiceCount(game, player.id))).toEqual([1, 1]);
    expect(legalBotActions(game).some((action) => action.type === "place")).toBe(false);
    expect(isDrawPosition(game)).toBe(true);
  });

  it("ends the game in a draw when the placement that leaves both players one die deadlocks the board", () => {
    const rows = DRAWN_BOARDS[0];
    const game = gameFromRows(withoutDieAt(rows, 0, 0));
    const [dieToPlace] = offBoardDice(game, "p1");
    dieToPlace.value = 6;

    expect(remainingDiceCount(game, "p1")).toBe(2);
    expect(remainingDiceCount(game, "p2")).toBe(1);
    expect(isDrawPosition(game)).toBe(false);

    const drawn = placeDie(game, dieToPlace.id, 0, 0);

    expect(drawn.phase).toBe("draw");
    expect(isGameOver(drawn)).toBe(true);
    expect(drawn.winnerId).toBeUndefined();
    expect(drawn.message).toContain("draw");
    expect(getDieAt(drawn, 0, 0)?.id).toBe(dieToPlace.id);
    expect(currentPlayer(drawn).id).toBe("p1");
  });

  it("freezes the game once it is drawn", () => {
    const game = gameFromRows(withoutDieAt(DRAWN_BOARDS[1], 5, 5));
    const [dieToPlace] = offBoardDice(game, "p1");
    dieToPlace.value = 2;
    const drawn = placeDie(game, dieToPlace.id, 5, 5);
    const boardDie = getDieAt(drawn, 5, 5);
    const [trayDie] = offBoardDice(drawn, "p1");

    expect(drawn.phase).toBe("draw");
    expect(endAction(drawn).phase).toBe("draw");
    expect(endAction(drawn).turnNumber).toBe(drawn.turnNumber);
    expect(rerollDice(drawn, [trayDie.id]).dice).toEqual(drawn.dice);
    expect(placeDie(drawn, trayDie.id, 0, 3).dice).toEqual(drawn.dice);
    expect(moveDie(drawn, boardDie!.id, 0, 3).dice).toEqual(drawn.dice);
    expect(legalBotActions(drawn)).toEqual([]);
    expect(runBotTurn(drawn).actions).toEqual([]);
    expect(restoreGame(serializeGame(drawn)).phase).toBe("draw");
  });

  it("settles a deadlock that was already on the board when a player passes or rerolls", () => {
    const game = gameFromRows(DRAWN_BOARDS[2]);
    const [trayDie] = offBoardDice(game, "p1");

    expect(game.phase).toBe("playing");
    expect(endAction(game).phase).toBe("draw");
    expect(rerollDice(game, [trayDie.id]).phase).toBe("draw");
  });

  it("keeps playing when moving dice can still open a space", () => {
    const game = gameFromRows(BLOCKED_BUT_PLAYABLE);
    expect(detectConflicts(game)).toEqual([]);

    expect(game.players.map((player) => remainingDiceCount(game, player.id))).toEqual([1, 1]);
    expect(legalBotActions(game).some((action) => action.type === "place")).toBe(false);
    expect(isDrawPosition(game)).toBe(false);

    const passed = endAction(game);
    expect(passed.phase).toBe("playing");
    expect(currentPlayer(passed).id).toBe("p2");

  });

  it("lets a blocked last-die board be rescued by two moves and then won", () => {
    const game = gameFromRows(BLOCKED_BUT_PLAYABLE);

    // The 1 slides up its column, then the 2 slides along its row into the gap.
    const afterFirst = moveDie(game, getDieAt(game, 1, 0)!.id, 0, 0);
    expect(afterFirst.phase).toBe("playing");
    expect(legalBotActions(afterFirst).some((action) => action.type === "place")).toBe(false);

    const afterSecond = moveDie(afterFirst, getDieAt(afterFirst, 1, 4)!.id, 1, 0);
    expect(afterSecond.phase).toBe("playing");

    const winnerId = currentPlayer(afterSecond).id;
    const [lastDie] = offBoardDice(afterSecond, winnerId);
    lastDie.value = 1;
    const won = placeDie(afterSecond, lastDie.id, 1, 4);

    expect(won.phase).toBe("won");
    expect(won.winnerId).toBe(winnerId);
  });

  it("is not a draw while any space accepts a die", () => {
    const game = gameFromRows(withoutDieAt(withoutDieAt(SOLVED, 0, 0), 5, 5));

    expect(detectConflicts(gameFromRows(SOLVED))).toEqual([]);
    expect(isDrawPosition(game)).toBe(false);
    expect(endAction(game).phase).toBe("playing");
  });

  it("is not a draw when removing a die from a deadlock reopens its space", () => {
    const game = gameFromRows(withoutDieAt(DRAWN_BOARDS[0], 0, 0));

    expect(isDrawPosition(game)).toBe(false);
    expect(endAction(game).phase).toBe("playing");
  });

  it("recognises a deadlock while players still hold several dice", () => {
    const game = gameFromRows(DEADLOCK_WITH_FOUR_SPACES);

    expect(detectConflicts(game)).toEqual([]);
    expect(game.players.map((player) => remainingDiceCount(game, player.id))).toEqual([2, 2]);
    expect(legalBotActions(game).some((action) => action.type === "place")).toBe(false);
    expect(isDrawPosition(game)).toBe(true);
    expect(endAction(game).phase).toBe("draw");
  });

  it("ends in a draw when a placement deadlocks the board with dice to spare", () => {
    // Player 1 holds three dice, player 2 holds two; filling row 1 seals the board.
    const game = gameFromRows(withoutDieAt(DEADLOCK_WITH_FOUR_SPACES, 0, 0));
    const [dieToPlace] = offBoardDice(game, "p1");
    dieToPlace.value = 5;

    expect(game.players.map((player) => remainingDiceCount(game, player.id))).toEqual([3, 2]);
    expect(isDrawPosition(game)).toBe(false);

    const drawn = placeDie(game, dieToPlace.id, 0, 0);

    expect(drawn.phase).toBe("draw");
    expect(drawn.winnerId).toBeUndefined();
    expect(drawn.players.map((player) => remainingDiceCount(drawn, player.id))).toEqual([2, 2]);
  });
});
