import { describe, expect, it, vi } from "vitest";
import { endAction, newGame, offBoardDice, placeDie, selectDie, setMode } from "../game/engine";
import { RoomGameQueue } from "./roomGameQueue";
import type { GameState } from "../game/types";
import {
  currentRoomStatus,
  normalizeAnonymousAuthError,
  optimisticRoomAfterGameCommit,
  rematchGameForRoom,
  playerNamesForRoom,
  playerControllersForRoom,
  roomSeatCount,
  type RoomBot,
  type RoomBundle,
  type GameCommitResult,
  turnProfileIdForGame,
  type RoomPlayer
} from "./disukoMultiplayer";
import type { DisukoProfileRow, DisukoRoomWithGameState } from "./supabase";

const createdAt = "2026-06-05T00:00:00.000Z";

function profile(id: string, displayName: string): DisukoProfileRow {
  return {
    id,
    display_name: displayName,
    friend_code: displayName.toUpperCase().slice(0, 6).padEnd(6, "2"),
    created_at: createdAt,
    updated_at: createdAt
  };
}

function room(game: GameState): DisukoRoomWithGameState {
  return {
    id: "room-1",
    room_code: "ABC123",
    host_profile_id: "profile-1",
    visibility: "public",
    status: "playing",
    player_count: 2,
    tabletop_mode: false,
    opponent_reroll_enabled: false,
    game_state: game,
    state_version: 4,
    turn_profile_id: "profile-1",
    created_at: createdAt,
    updated_at: createdAt,
    started_at: createdAt,
    finished_at: null
  };
}

function roomPlayers(): RoomPlayer[] {
  return [
    {
      room_id: "room-1",
      profile_id: "profile-1",
      seat_index: 0,
      is_host: true,
      joined_at: createdAt,
      profile: profile("profile-1", "Hermione")
    },
    {
      room_id: "room-1",
      profile_id: "profile-2",
      seat_index: 1,
      is_host: false,
      joined_at: createdAt,
      profile: profile("profile-2", "Ron")
    }
  ];
}

function roomBots(): RoomBot[] {
  return [{
    room_id: "room-1",
    seat_index: 1,
    difficulty: "very-easy",
    display_name: "PC 2",
    created_by_profile_id: "profile-1",
    joined_at: createdAt
  }];
}

describe("Disuko multiplayer mapping", () => {
  it("maps Supabase room seats to engine player names", () => {
    expect(playerNamesForRoom(roomPlayers(), 2)).toEqual(["Hermione", "Ron"]);
  });

  it("maps the active engine player to the seated Supabase profile", () => {
    const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "turns" });
    const nextTurn = endAction(game);

    expect(turnProfileIdForGame(roomPlayers(), game)).toBe("profile-1");
    expect(turnProfileIdForGame(roomPlayers(), nextTurn)).toBe("profile-2");
  });

  it("increments state version and advances the turn profile for optimistic commits", () => {
    const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "commit" });
    const nextTurn = endAction(game);
    const optimistic = optimisticRoomAfterGameCommit(room(game), roomPlayers(), "profile-1", nextTurn);

    expect(optimistic?.state_version).toBe(5);
    expect(optimistic?.turn_profile_id).toBe("profile-2");
    expect(optimistic?.game_state?.turnNumber).toBe(2);
  });

  it("marks a won game finished and keeps the winner as the turn profile", () => {
    const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "won" });
    const wonGame: GameState = {
      ...game,
      phase: "won",
      winnerId: "p1"
    };
    const optimistic = optimisticRoomAfterGameCommit(room(game), roomPlayers(), "profile-1", wonGame);

    expect(optimistic?.status).toBe("finished");
    expect(optimistic?.turn_profile_id).toBe("profile-1");
    expect(optimistic?.finished_at).not.toBeNull();
  });

  it("marks a drawn game finished", () => {
    const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "draw" });
    const drawnGame: GameState = { ...game, phase: "draw", winnerId: undefined };
    const optimistic = optimisticRoomAfterGameCommit(room(game), roomPlayers(), "profile-1", drawnGame);

    expect(optimistic?.status).toBe("finished");
    expect(optimistic?.turn_profile_id).toBe("profile-1");
    expect(optimistic?.finished_at).not.toBeNull();
  });

  it("deals a fresh game to the same seats for a rematch", () => {
    const finished: GameState = { ...newGame({ skipOpeningRoll: true, playerCount: 2, seed: "first" }), phase: "won", winnerId: "p1" };
    const finishedRoom = { ...room(finished), status: "finished" as const };
    const rematch = rematchGameForRoom({ room: finishedRoom, players: roomPlayers(), bots: [], pendingInvites: [] });

    expect(rematch.seed).not.toBe(finished.seed);
    expect(rematch.seed).toContain(String(finishedRoom.state_version + 1));
    expect(rematch.winnerId).toBeUndefined();
    expect(rematch.phase).not.toBe("won");
    expect(rematch.players.map((player) => player.name)).toEqual(roomPlayers().map((player) => player.profile.display_name));
    expect(offBoardDice(rematch, "p1")).toHaveLength(18);
  });

  it("labels current rooms by async turn state", () => {
    const game = newGame({ skipOpeningRoll: true, playerCount: 2, seed: "current-rooms" });
    const playingRoom = room(game);

    expect(currentRoomStatus(playingRoom, "profile-1")).toBe("your-turn");
    expect(currentRoomStatus({ ...playingRoom, turn_profile_id: "profile-2" }, "profile-1")).toBe("waiting");
    expect(currentRoomStatus({ ...playingRoom, status: "lobby", turn_profile_id: null }, "profile-1")).toBe("lobby");
    expect(currentRoomStatus({ ...playingRoom, status: "finished" }, "profile-1")).toBe("finished");
  });

  it("turns anonymous-auth 422 errors into setup guidance", () => {
    const normalized = normalizeAnonymousAuthError({ status: 422, message: "Anonymous sign-ins are disabled" });

    expect(normalized.message).toContain("anonymous sign-ins are disabled");
  });

  it("hydrates mixed human and bot seats in engine order", () => {
    const players = [roomPlayers()[0]];
    const bots = roomBots();

    expect(playerNamesForRoom(players, 2, bots)).toEqual(["Hermione", "PC 2"]);
    expect(playerControllersForRoom(bots, 2)).toEqual([
      { kind: "human" },
      { kind: "bot", difficulty: "very-easy" }
    ]);
    expect(roomSeatCount(players, bots)).toBe(2);
  });

  it("maps bot turns to the host controller without labeling them as the host's turn", () => {
    const players = [roomPlayers()[0]];
    const bots = roomBots();
    const game = newGame({ skipOpeningRoll: true,
      playerCount: 2,
      seed: "bot-controller",
      playerControllers: [{ kind: "human" }, { kind: "bot", difficulty: "hard" }]
    });
    const botTurn = endAction(game);
    const botRoom = { ...room(botTurn), turn_profile_id: "profile-1" };

    expect(turnProfileIdForGame(players, botTurn, bots, "profile-1")).toBe("profile-1");
    expect(currentRoomStatus(botRoom, "profile-1", bots)).toBe("bot-turn");
    expect(currentRoomStatus(botRoom, "profile-2", bots)).toBe("bot-turn");
    expect(optimisticRoomAfterGameCommit(room(game), players, "profile-1", botTurn, bots)?.turn_profile_id).toBe("profile-1");
  });
});


describe("online game input queue", () => {
  function start() {
    const game = { ...newGame({ skipOpeningRoll: true, playerCount: 2, seed: "online-input" }), actionCredits: 3 };
    const initial: RoomBundle = { room: room(game), players: roomPlayers(), bots: [], pendingInvites: [] };
    let server = initial;
    const writes: Array<(result: GameCommitResult) => void> = [];
    const write = vi.fn(() => new Promise<GameCommitResult>(resolve => writes.push(resolve)));
    const read = vi.fn(async () => server);
    const queue = new RoomGameQueue(initial.room.id, "profile-1", write, read);
    queue.accept(initial);
    function saved(base: RoomBundle, next: GameState) {
      server = { ...base, room: optimisticRoomAfterGameCommit(base.room, base.players, "profile-1", next)! };
      return server;
    }
    return { game, initial, queue, read, write, writes, saved };
  }

  it("keeps drafts local and submits rapid actions in order, even if realtime echoes arrive first", async () => {
    const { game, initial, queue, write, writes, saved } = start();
    const dice = offBoardDice(game, "p1");
    const first = selectDie(setMode(game, "place"), dice[0].id);
    queue.submit(game, first, true);
    queue.accept(structuredClone(initial));
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(first);
    expect(write).not.toHaveBeenCalled();
    const move = placeDie(first, dice[0].id, 0, 0);
    queue.submit(first, move);
    const second = selectDie(setMode(move, "place"), dice[1].id);
    queue.submit(move, second, true);
    const ack = saved(initial, move);
    queue.accept(JSON.parse(JSON.stringify(ack)));
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(second);
    const next = placeDie(second, dice[1].id, 5, 5);
    queue.submit(second, next);
    expect(write).toHaveBeenCalledTimes(1);
    writes[0]({ ok: true, room: structuredClone(ack.room) });
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write).toHaveBeenNthCalledWith(2, ack.room, initial.players, "profile-1", next, []);
    queue.accept(initial);
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(next);
    writes[1]({ ok: true, room: saved(ack, next).room });
    await vi.waitFor(() => expect(queue.getSnapshot().syncing).toBe(false));
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(next);
  });

  it("invalidates local selections and delayed actions after another device advances the room", () => {
    const { game, initial, queue, write, saved } = start();
    const draft = setMode(game, "reroll");
    queue.submit(game, draft, true);
    const remote = endAction(game);
    queue.accept(saved(initial, remote));
    queue.submit(draft, endAction(draft));
    expect(write).not.toHaveBeenCalled();
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(remote);
    expect(queue.getSnapshot().error).toMatch(/board changed/i);
  });

  it("rolls back dependent inputs on conflict and never sends them against the refreshed game", async () => {
    const { game, initial, queue, write, writes, saved } = start();
    const die = offBoardDice(game, "p1")[0];
    const move = placeDie(game, die.id, 0, 0);
    queue.submit(game, move);
    queue.submit(move, endAction(move));
    const elsewhere = placeDie(game, die.id, 1, 1);
    saved(initial, elsewhere);
    writes[0]({ ok: false, reason: "stale-state" });
    await vi.waitFor(() => expect(queue.getSnapshot().syncing).toBe(false));
    expect(write).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(elsewhere);
    expect(queue.getSnapshot().error).toBeTruthy();
  });

  it("reconciles a lost acknowledgement before sending the next move", async () => {
    const { game, initial, queue, write, writes, saved } = start();
    const move = placeDie(game, offBoardDice(game, "p1")[0].id, 0, 0);
    const next = endAction(move);
    queue.submit(game, move);
    queue.submit(move, next);
    const ack = saved(initial, move);
    writes[0]({ ok: false, reason: "stale-state" });
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    writes[1]({ ok: true, room: saved(ack, next).room });
    await vi.waitFor(() => expect(queue.getSnapshot().syncing).toBe(false));
    expect(queue.getSnapshot().error).toBeNull();
    expect(queue.getSnapshot().bundle?.room.game_state).toBe(next);
  });
});
