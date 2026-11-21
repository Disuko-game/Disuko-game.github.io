import type { GameState } from "../game/types";
import {
  commitRoomGameState,
  loadRoomBundle,
  optimisticRoomAfterGameCommit,
  type RoomBundle
} from "./disukoMultiplayer";

type Room = RoomBundle["room"];
interface QueuedMove {
  base: Room;
  result: Room;
}

interface RoomView {
  bundle: RoomBundle | null;
  syncing: boolean;
  error: string | null;
}

// JSONB can return reordered keys, and JSON drops optional undefined properties.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => left[key] !== undefined);
  return keys.length === Object.keys(right).filter(key => right[key] !== undefined).length
    && keys.every(key => sameJson(left[key], right[key]));
}

function sameRevision(a: Room, b: Room): boolean {
  return a.state_version === b.state_version && a.status === b.status
    && a.turn_profile_id === b.turn_profile_id && sameJson(a.game_state, b.game_state);
}

/** Keeps transient selections local. Sends complete, engine-produced actions one at a time under the server's revision guard. */
export class RoomGameQueue {
  private confirmed: RoomBundle | null = null;
  private draft: GameState | null = null;
  private pending: QueuedMove[] = [];
  private draining = false;
  private needsRefresh = false;
  private refreshSerial = 0;
  private lastAcceptedRead = 0;
  private listeners = new Set<() => void>();
  private snapshot: RoomView = { bundle: null, syncing: false, error: null };

  constructor(
    private roomId: string,
    private profileId: string,
    private write = commitRoomGameState,
    private read = loadRoomBundle
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(error: string | null = this.snapshot.error) {
    let bundle = this.confirmed;
    if (bundle) {
      const room = this.pending.at(-1)?.result ?? bundle.room;
      bundle = { ...bundle, room: this.draft ? { ...room, game_state: this.draft } : room };
    }
    this.snapshot = { bundle, syncing: this.pending.length > 0, error };
    this.listeners.forEach(listener => listener());
  }

  accept(bundle: RoomBundle) {
    if (bundle.room.id !== this.roomId) return;
    const previous = this.confirmed?.room;
    let room = bundle.room;
    if (previous && previous.state_version > room.state_version) return;
    if (room.game_state?.tabletopMode) {
      room = { ...room, game_state: { ...room.game_state, tabletopMode: false } };
    }
    let error = this.needsRefresh ? null : this.snapshot.error;
    if (previous && sameRevision(previous, room)) {
      room = { ...room, game_state: previous.game_state };
    } else {
      // A realtime echo may beat its PATCH response. Keep both the optimistic chain and its draft in that case.
      const echo = this.pending.find(move => sameRevision(move.result, room));
      if (echo) {
        room = { ...room, game_state: echo.result.game_state };
      } else {
        if (this.pending.length) error = "The room advanced. Check the board before playing again.";
        this.pending = [];
        this.draft = null;
      }
    }
    this.confirmed = { ...bundle, room };
    this.needsRefresh = false;
    this.publish(error);
  }

  refresh = async () => {
    const id = ++this.refreshSerial;
    const bundle = await this.read(this.roomId);
    // Roster changes in a lobby need not advance the game version.
    if (id >= this.lastAcceptedRead || bundle.room.state_version > (this.confirmed?.room.state_version ?? -1)) {
      this.lastAcceptedRead = Math.max(id, this.lastAcceptedRead);
      this.accept(bundle);
    }
  };

  submit(baseGame: GameState, nextGame: GameState, selection = false) {
    const room = this.snapshot.bundle?.room;
    if (!room || !this.confirmed) return;
    if (this.needsRefresh) {
      void this.refresh().catch(() => this.publish("Connection lost. Reconnect to sync the board."));
      this.publish("Checking the latest board. Try your move again after it syncs.");
      return;
    }
    if (baseGame !== room.game_state) {
      this.publish("The board changed. Check your move and try again.");
      return;
    }
    if (room.status !== "playing" || room.turn_profile_id !== this.profileId) {
      this.publish("It is not your turn yet.");
      return;
    }
    if (selection) {
      this.draft = nextGame;
    } else {
      // A selection lives only in the rendered state. The guarded base for this write is the last full action.
      const base = this.pending.at(-1)?.result ?? this.confirmed.room;
      const result = optimisticRoomAfterGameCommit(base, this.confirmed.players, this.profileId, nextGame, this.confirmed.bots);
      if (!result) {
        this.publish("The next player could not be found. Refresh the room and try again.");
        return;
      }
      this.pending.push({ base, result });
      this.draft = null;
    }
    this.publish(null);
    if (!selection) void this.drain();
  }

  private async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.confirmed && this.pending.length) {
        const move = this.pending[0];
        try {
          if (sameRevision(this.confirmed.room, move.base)) {
            const result = await this.write(move.base, this.confirmed.players, this.profileId, move.result.game_state!, this.confirmed.bots);
            if (this.pending[0] !== move) continue;
            if (!result.ok || !result.room) throw new Error("The room changed. Check the refreshed board.");
            this.accept({ ...this.confirmed, room: result.room });
          }
          if (this.pending[0] !== move) continue;
          if (!sameRevision(this.confirmed.room, move.result)) throw new Error("The room changed. Check the refreshed board.");
        } catch (error) {
          if (this.pending[0] !== move) continue;
          // The server may have applied a write even if its response was lost. Check before discarding dependent inputs.
          try {
            await this.refresh();
          } catch {
            this.needsRefresh = true;
          }
          if (this.pending[0] !== move) continue;
          if (!sameRevision(this.confirmed.room, move.result)) {
            this.pending = [];
            this.draft = null;
            this.publish(this.needsRefresh ? "Connection lost. Reconnect or refresh to sync the board."
              : error instanceof Error ? error.message : "Could not save the move. Check the refreshed board.");
            break;
          }
        }
        this.pending.shift();
        this.publish();
      }
    } finally {
      this.draining = false;
    }
  }
}
