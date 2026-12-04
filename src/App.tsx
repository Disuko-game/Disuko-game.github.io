import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode
} from "react";
import { applyBotAction, chooseBotAction, runBotTurn } from "./game/bot";
import { shouldAnimateObservedAction } from "./game/actionPlayback";
import { createPortal } from "react-dom";
import "./homeMenu.css";
import { boxIndex, cellsForBox } from "./game/geometry";
import {
  challengeViolation,
  canRerollOpponentDie,
  completeOpeningRoll,
  conflictCellKeys,
  conflictDieIds,
  currentPlayer,
  getDieAt,
  isGameOver,
  isOnBoard,
  moveDie,
  newGame,
  offBoardDice,
  placeDie,
  recentBoardChangesForCurrentTurn,
  rerollDice,
  restoreGame,
  selectDie,
  serializeGame,
  setSelectedRerollDice,
  setMode,
  wasDieMovedThisTurn,
  wouldMoveDieConflict,
  wouldPlaceDieConflict
} from "./game/engine";
import { groupDiceByValue, type DiceValueGroup } from "./game/diceOrdering";
import {
  BOARD_SIZE,
  DICE_VALUES,
  type ActionMode,
  type BotDifficulty,
  type DiceValue,
  type Die,
  type GameState,
  type Player,
  type PlayerColor,
  type PlayerController
} from "./game/types";
import {
  activeRoomBot,
  createCurrentProfile,
  createRoom,
  currentRoomStatus,
  deleteRoom,
  inviteFriendToRoom,
  joinRoom,
  joinRoomByCode,
  leaveRoom,
  loadCurrentProfile,
  loadCurrentRooms,
  loadFriendsState,
  loadPublicRooms,
  loadRoomInvites,
  playerIdForSeat,
  roomSeatCount,
  rematchRoom,
  resignRoom,
  respondToFriendRequest,
  respondToRoomInvite,
  sendFriendRequest,
  startRoomIfReady,
  subscribeToPlayerEvents,
  subscribeToRoom,
  updateCurrentProfileName,
  type CurrentRoomSummary,
  type FriendSummary,
  type FriendsState,
  type PublicRoomSummary,
  type RoomBundle,
  type RoomInviteSummary,
  type RoomVisibility
} from "./lib/disukoMultiplayer";
import { RoomGameQueue } from "./lib/roomGameQueue";
import { isSupabaseConfigured, type DisukoProfileRow } from "./lib/supabase";
import { isTabletopViewportSupported } from "./tabletopFit";
import {
  REROLL_GATHER_DURATION_MS,
  rerollVariantFromKey
} from "./game/rerollTumbles";
import { preloadRollPhysics } from "./game/rollPhysicsClient";
import { playTableCue } from "./tableAudio";
import { SoundToggle } from "./SoundToggle";
import { AnimationSpeedControl } from "./AnimationSpeedControl";
import { animationMs } from "./animationSpeed";

const loadRerollDice3D = () => import("./RerollDice3D");
const RerollDice3D = lazy(loadRerollDice3D);
const LiveDice3DLayer = lazy(() => import("./LiveDice3DLayer"));

const STORAGE_KEY = "disuko-save-v1";
const DRAG_THRESHOLD_PX = 8;
const REROLL_STACK_LONG_PRESS_MS = 450;
const REROLL_LAND_PAUSE_MS = 260;
const REROLL_RETURN_DURATION_MS = 560;
const INVALID_MOVE_ANIMATION_MS = 2160;
const INVALID_MOVE_REDUCED_FEEDBACK_MS = 1100;
const INVALID_RETURN_DURATION_MS = 560;
const COMPLETION_HIGHLIGHT_MS = 780;
const COMPLETION_BONUS_MS = 980;
const COMPACT_TRAY_INITIAL_HEIGHT_PX = 720;
const LOCAL_BOT_FIRST_ACTION_DELAY_MS = 900;
const LOCAL_BOT_NEXT_ACTION_DELAY_MS = 760;
const LOCAL_BOT_COMPLETION_ANIMATION_GAP_MS = 180;
const OBSERVED_MOVE_MS = 1150;
const INVALID_SET_DOWN_MS = 200;
// Spare height compact trays (dice already full size) need before the roomy layout returns.
const COMPACT_TRAY_RELEASE_MARGIN_PX = 64;
// Roughly what the tight layout saves with its shorter header.
const TIGHT_HEADER_SAVING_PX = 36;
// How far compact tray dice may grow back toward full size when height allows.
const COMPACT_TRAY_DIE_BOOST_MAX_REM = 0.57;
// A tray grows slightly more than its dice do, because wells are a touch taller than wide.
const TRAY_HEIGHT_PER_DIE_PX = 1.06;
const COMPLETION_FEEDBACK_COLOR = "var(--blue)";
const CONFLICT_BLOCKER_FEEDBACK_COLOR = COMPLETION_FEEDBACK_COLOR;
const INVALID_MOVE_FEEDBACK_COLOR = "#f34c34";
const CONFETTI_COLORS = ["#fff1bf", "#f4b515", "#08a832", "#0878d6", "#e43322"] as const;
const logoUrl = `${import.meta.env.BASE_URL}logo.png`;
const boardIndexes = Array.from({ length: 36 }, (_, index) => ({
  row: Math.floor(index / 6),
  col: index % 6
}));
const confettiPieces = Array.from({ length: 64 }, (_, index) => ({
  id: index,
  laneOffset: (((index * 37) % 101) / 100 - 0.5) * 2,
  landingOffset: (((index * 53) % 101) / 100 - 0.5) * 2,
  delayMs: (index % 16) * 64,
  durationMs: 1820 + (index % 6) * 130,
  widthRem: 0.28 + (index % 3) * 0.08,
  heightRem: 0.48 + (index % 4) * 0.08,
  spinDeg: (index % 2 === 0 ? 1 : -1) * (420 + (index % 7) * 48),
  color: CONFETTI_COLORS[index % CONFETTI_COLORS.length]
}));

const pipPositions: Record<number, { col: number; row: number }> = {
  1: { col: 1, row: 1 },
  2: { col: 3, row: 1 },
  3: { col: 1, row: 2 },
  4: { col: 2, row: 2 },
  5: { col: 3, row: 2 },
  6: { col: 1, row: 3 },
  7: { col: 3, row: 3 }
};

const pipMap: Record<DiceValue, number[]> = {
  1: [4],
  2: [1, 7],
  3: [1, 4, 7],
  4: [1, 2, 6, 7],
  5: [1, 2, 4, 6, 7],
  6: [1, 2, 3, 5, 6, 7]
};
const placeholderDice = Object.fromEntries(
  DICE_VALUES.map((value) => [
    value,
    { id: `placeholder-${value}`, ownerId: "placeholder", value, row: null, col: null }
  ])
) as Record<DiceValue, Die>;

const playerColorCssVars: Record<PlayerColor, string> = {
  blue: "var(--blue)",
  red: "var(--red)",
  green: "var(--green)",
  yellow: "var(--yellow)"
};
const BOT_DIFFICULTIES: BotDifficulty[] = ["very-easy", "easy", "medium", "hard"];
const DIFFICULTY_TONES: Record<BotDifficulty, string> = { "very-easy": "green", easy: "blue", medium: "yellow", hard: "red" };

function botDisplayName(_difficulty: BotDifficulty, pcNumber: number): string {
  return "PC " + pcNumber;
}

function botDifficultyLabel(difficulty: BotDifficulty): string {
  return difficulty === "very-easy"
    ? "Very Easy"
    : `${difficulty[0].toUpperCase()}${difficulty.slice(1)}`;
}


type SetupStartOptions = {
  playerCount: 2 | 3 | 4;
  playerNames: string[];
  playerControllers: PlayerController[];
  tabletopMode: boolean;
  opponentRerollEnabled: boolean;
};

type AppView = "home" | "local-setup" | "local-game" | "online-games" | "online-create" | "online-join" | "friends" | "settings";
type TabletopSlot = "top" | "right" | "bottom" | "left";
type CompletionRewardPhase = "highlight" | "bonus";
type InvalidReturnKind = "move" | "place";

type CreateGameRequest = {
  playerCount: 2 | 3 | 4;
  invitedProfileIds: string[];
  botSeats: Array<{ seatIndex: number; difficulty: BotDifficulty; name?: string }>;
  hasOpenSeats: boolean;
  opponentRerollEnabled: boolean;
};

interface OnlineDashboardData {
  friendsState: FriendsState;
  currentRooms: CurrentRoomSummary[];
  publicRooms: PublicRoomSummary[];
  roomInvites: RoomInviteSummary[];
}

interface ViewportSize {
  width: number;
  height: number;
  rootFontSizePx: number;
}

interface ScreenPoint {
  x: number;
  y: number;
}

interface BotDragAnimation {
  id: number;
  durationMs: number;
  die: Die;
  from: ScreenPoint;
  to: ScreenPoint;
  size: number;
}
type RerollAnimationPhase = "gathering" | "rolling" | "landed" | "returning";

interface RerollAnimation {
  phase: RerollAnimationPhase;
  dice: Die[];
  finalGame: GameState;
  baseGame?: GameState;
  commitOnFinish: boolean;
  variant: number;
}

function localBotActionDelay(lastAction: GameState["lastAction"], isFirstBotAction: boolean): number {
  if (lastAction?.type === "reroll") {
    return LOCAL_BOT_COMPLETION_ANIMATION_GAP_MS;
  }

  const completedSetCount = lastAction?.completedKeys.length ?? 0;

  if (completedSetCount > 0) {
    return (
      completedSetCount * COMPLETION_HIGHLIGHT_MS +
      COMPLETION_BONUS_MS +
      LOCAL_BOT_COMPLETION_ANIMATION_GAP_MS
    );
  }

  return isFirstBotAction ? LOCAL_BOT_FIRST_ACTION_DELAY_MS : LOCAL_BOT_NEXT_ACTION_DELAY_MS;
}


function centerOfElement(element: HTMLElement): ScreenPoint {
  const rect = element.getBoundingClientRect();

  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2
  };
}

interface InvalidMovePreview {
  id: number;
  durationMs: number;
  die: Die;
  returnKind: InvalidReturnKind;
  showsInvalidFeedback: boolean;
  setDownFrom?: ScreenPoint;
  startX: number;
  startY: number;
  returnX: number;
  returnY: number;
}

interface ConflictBlockerHighlight {
  row: number;
  col: number;
  id: number;
  dieIds: string[];
  color: string;
  messageColor: string;
  playerSlot?: TabletopSlot;
}

interface TrackedTurn {
  seed: string;
  turnNumber: number;
  currentPlayerIndex: number;
  phase: GameState["phase"];
}

type DragPointerEvent = {
  pointerId: number;
  clientX: number;
  clientY: number;
  preventDefault: () => void;
};

interface QueuedCompletionReward {
  playerId: string;
  completedKeys: string[];
}

interface CompletionReward extends QueuedCompletionReward {
  id: number;
  activeIndex: number;
  phase: CompletionRewardPhase;
}

interface BoardCompletionReward {
  id: number;
  activeKey: string | null;
  bonusActions: number | null;
  color: string;
  playerSlot?: TabletopSlot;
}

interface WinnerCelebrationLayout {
  playerId: string;
  playerNumber: number;
  playerName: string;
  color: string;
  playerSlot: TabletopSlot;
  trayX: number;
  trayY: number;
  trayWidth: number;
  trayHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}

interface CompletionSegment {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  outline: "area" | "die";
}

export default function App(): ReactElement {
  const [tablePlayingAction, setTablePlayingAction] = useState(false);
  const [game, setGame] = useState<GameState | null>(() => loadSavedGame());
  const [view, setView] = useState<AppView>("home");
  const [showMenu, setShowMenu] = useState(false);
  const [profile, setProfile] = useState<DisukoProfileRow | null>(null);
  const [profileName, setProfileName] = useState("");
  const [friendsState, setFriendsState] = useState<FriendsState>(emptyFriendsState);
  const [currentRooms, setCurrentRooms] = useState<CurrentRoomSummary[]>([]);
  const [publicRooms, setPublicRooms] = useState<PublicRoomSummary[]>([]);
  const [roomInvites, setRoomInvites] = useState<RoomInviteSummary[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [onlineLoading, setOnlineLoading] = useState(true);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const currentRoomSubscriptionKey = useMemo(
    () => currentRooms.map((summary) => summary.room.id).sort().join("|"),
    [currentRooms]
  );
  const joinablePublicRooms = useMemo(() => {
    const currentRoomIds = new Set(currentRooms.map((summary) => summary.room.id));

    return publicRooms.filter((summary) => !currentRoomIds.has(summary.room.id));
  }, [currentRooms, publicRooms]);
  const hasOnlineAlert = profile
    ? roomInvites.length > 0 || currentRooms.some((summary) => currentRoomStatus(summary.room, profile.id, summary.bots) === "your-turn")
    : false;

  useEffect(() => {
    if (!game) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }

    window.localStorage.setItem(STORAGE_KEY, serializeGame(game));

  }, [game]);
  useEffect(() => {
    if (view !== "local-game" || !game || game.phase !== "playing" || tablePlayingAction) {
      return;
    }

    const activePlayer = currentPlayer(game);

    if (activePlayer.controller.kind !== "bot") {
      return;
    }

    const isFirstBotAction = game.lastAction?.playerId !== activePlayer.id;
    const timer = window.setTimeout(() => {
      setGame((currentGame) => {
        if (!currentGame || currentGame.phase !== "playing") return currentGame;
        const bot = currentPlayer(currentGame);
        if (bot.controller.kind !== "bot") return currentGame;
        return applyBotAction(
          currentGame,
          chooseBotAction(currentGame, bot.controller.difficulty)
        );
      });
    }, animationMs(localBotActionDelay(game.lastAction, isFirstBotAction)));

    return () => window.clearTimeout(timer);
  }, [game, view, tablePlayingAction]);

  const applyDashboardData = (data: OnlineDashboardData) => {
    setFriendsState(data.friendsState);
    setCurrentRooms(data.currentRooms);
    setPublicRooms(data.publicRooms);
    setRoomInvites(data.roomInvites);
  };

  const refreshDashboard = async (currentProfile = profile) => {
    if (!currentProfile) {
      return;
    }

    applyDashboardData(await loadOnlineDashboard(currentProfile.id));
  };

  useEffect(() => {
    if (!isSupabaseConfigured()) {
      setOnlineLoading(false);
      return;
    }

    let canceled = false;

    const load = async () => {
      try {
        const nextProfile = await loadCurrentProfile();

        if (canceled) {
          return;
        }

        setProfile(nextProfile);
        setProfileName(nextProfile?.display_name ?? "");

        if (nextProfile) {
          const dashboard = await loadOnlineDashboard(nextProfile.id);

          if (!canceled) {
            applyDashboardData(dashboard);
          }
        }
      } catch (caughtError) {
        if (!canceled) {
          setOnlineError(profileErrorMessage(caughtError));
        }
      } finally {
        if (!canceled) {
          setOnlineLoading(false);
        }
      }
    };

    void load();

    return () => {
      canceled = true;
    };
  }, []);

  useEffect(() => {
    if (!profile) {
      return;
    }

    return subscribeToPlayerEvents(profile.id, () => {
      void refreshDashboard(profile);
    });
  }, [profile]);

  useEffect(() => {
    if (!profile || !currentRoomSubscriptionKey) {
      return;
    }

    const unsubscribes = currentRoomSubscriptionKey
      .split("|")
      .filter(Boolean)
      .map((roomId) => subscribeToRoom(roomId, () => {
        void refreshDashboard(profile);
      }));

    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, [profile, currentRoomSubscriptionKey]);

  const startGame = ({ playerCount, tabletopMode, opponentRerollEnabled, playerNames, playerControllers }: SetupStartOptions) => {
    setGame(newGame({ playerCount, tabletopMode, opponentRerollEnabled, playerNames, playerControllers }));
    setShowMenu(false);
    setView("local-game");
  };

  const handleProfileSave = async (displayName: string) => {
    setOnlineBusy(true);
    setOnlineError(null);

    try {
      const nextProfile = profile
        ? await updateCurrentProfileName(profile.id, displayName)
        : await createCurrentProfile(displayName);

      setProfile(nextProfile);
      setProfileName(nextProfile.display_name);
      await refreshDashboard(nextProfile);
    } catch (caughtError) {
      setOnlineError(profileErrorMessage(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleFriendRequest = async (friendCode: string) => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      await sendFriendRequest(profile.id, friendCode);
      await refreshDashboard(profile);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleFriendResponse = async (request: FriendSummary, status: "accepted" | "declined" | "canceled") => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      await respondToFriendRequest(request.request.id, status);
      await refreshDashboard(profile);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleCreateOnlineGame = async ({ playerCount, invitedProfileIds, botSeats, hasOpenSeats, opponentRerollEnabled }: CreateGameRequest) => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      const bundle = await createRoom(profile.id, {
        playerCount,
        visibility: hasOpenSeats ? "public" : "private",
        botSeats,
        opponentRerollEnabled
      });

      await Promise.all(invitedProfileIds.map((friendProfileId) => inviteFriendToRoom(bundle.room.id, profile.id, friendProfileId)));
      await refreshDashboard(profile);
      setActiveRoomId(bundle.room.id);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleJoinByCode = async (joinCode: string) => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      const bundle = await joinRoomByCode(profile.id, joinCode);
      setActiveRoomId(bundle.room.id);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleJoinRoom = async (roomId: string) => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      const bundle = await joinRoom(profile.id, roomId);
      setActiveRoomId(bundle.room.id);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleRoomInvite = async (invite: RoomInviteSummary, status: "accepted" | "declined") => {
    if (!profile) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      const bundle = await respondToRoomInvite(invite.invite, profile.id, status);
      await refreshDashboard(profile);

      if (bundle) {
        setActiveRoomId(bundle.room.id);
      }
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  const handleRoomExit = async (summary: CurrentRoomSummary) => {
    if (!profile) {
      return;
    }

    const isLobby = summary.room.status === "lobby";
    const isHost = summary.room.host_profile_id === profile.id;
    const action = isLobby || summary.room.status === "finished"
      ? (isHost ? "delete" : "leave")
      : "resign";
    const prompt = action === "delete"
      ? "Delete this game? This cannot be undone."
      : action === "leave"
        ? "Leave this game lobby?"
        : "Resign from this game? The game will end for every player.";

    if (!window.confirm(prompt)) {
      return;
    }

    setOnlineBusy(true);
    setOnlineError(null);

    try {
      if (action === "delete") {
        await deleteRoom(summary.room.id);
      } else if (action === "leave") {
        await leaveRoom(profile.id, summary.room.id);
      } else {
        await resignRoom(summary.room.id);
      }

      await refreshDashboard(profile);
    } catch (caughtError) {
      setOnlineError(formatError(caughtError));
    } finally {
      setOnlineBusy(false);
    }
  };

  if (activeRoomId && profile) {
    return (
      <OnlineRoomSession
        key={activeRoomId}
        roomId={activeRoomId}
        profile={profile}
        friends={friendsState.friends}
        onExit={() => {
          setActiveRoomId(null);
          void refreshDashboard(profile);
          setView("online-games");
        }}
      />
    );
  }

  if (isOnlineView(view) && isSupabaseConfigured() && onlineLoading) {
    return <OnlineLoadingScreen section={menuSectionForView(view)} onBack={() => setView("home")} />;
  }

  if (isOnlineView(view) && isSupabaseConfigured() && !profile) {
    return (
      <ProfileGate
        section={menuSectionForView(view)}
        initialName={profileName}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("home")}
        onSubmit={handleProfileSave}
      />
    );
  }

  if (!isSupabaseConfigured() && isOnlineView(view)) {
    return <OnlineSetupNeeded section={menuSectionForView(view)} onBack={() => setView("home")} />;
  }

  if (view === "local-game" && game) {
    return (
      <GameScreen
        key={game.seed}
        game={game}
        onCommit={(next) => setGame(next)}
        onPlaybackBusyChange={setTablePlayingAction}
        onOpenMenu={() => setShowMenu(true)}
        onHeaderAction={() => {
          setShowMenu(false);
          setView("home");
        }}
        onNewGame={() => setView("local-setup")}
        onRematch={() => {
          setShowMenu(false);
          setGame(
            newGame({
              playerCount: game.players.length as 2 | 3 | 4,
              tabletopMode: game.tabletopMode,
              opponentRerollEnabled: game.opponentRerollEnabled,
              playerNames: game.players.map((player) => player.name),
              playerControllers: game.players.map((player) => player.controller)
            })
          );
        }}
        newGameLabel="Home"
      >
        {showMenu ? (
          <MenuOverlay
            game={game}
            onResume={() => setShowMenu(false)}
            onNewGame={() => {
              setShowMenu(false);
              setView("local-setup");
            }}
          />
        ) : null}
      </GameScreen>
    );
  }

  if (view === "local-setup" || view === "local-game") {
    return (
      <LocalSetupScreen
        onStart={startGame}
        onCancel={() => setView("home")}
      />
    );
  }

  if (view === "online-games" && profile) {
    return (
      <OnlineGamesScreen
        profile={profile}
        rooms={currentRooms}
        invites={roomInvites}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("home")}
        onOpenRoom={(roomId) => {
          setOnlineError(null);
          setActiveRoomId(roomId);
        }}
        onExit={(summary) => void handleRoomExit(summary)}
        onAcceptInvite={(invite) => void handleRoomInvite(invite, "accepted")}
        onDeclineInvite={(invite) => void handleRoomInvite(invite, "declined")}
        onCreate={() => setView("online-create")}
        onJoin={() => setView("online-join")}
        onRefresh={() => void refreshDashboard(profile)}
      />
    );
  }

  if (view === "online-create" && profile) {
    return (
      <OnlineCreateGameScreen
        profile={profile}
        friends={friendsState.friends}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("online-games")}
        onCreate={(request) => void handleCreateOnlineGame(request)}
      />
    );
  }

  if (view === "online-join" && profile) {
    return (
      <OnlineJoinGameScreen
        rooms={joinablePublicRooms}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("online-games")}
        onJoinByCode={(joinCode) => void handleJoinByCode(joinCode)}
        onJoinRoom={(roomId) => void handleJoinRoom(roomId)}
        onRefresh={() => void refreshDashboard(profile)}
      />
    );
  }

  if (view === "friends" && profile) {
    return (
      <FriendsScreen
        profile={profile}
        friendsState={friendsState}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("home")}
        onSendRequest={(friendCode) => void handleFriendRequest(friendCode)}
        onRespond={(request, status) => void handleFriendResponse(request, status)}
      />
    );
  }

  if (view === "settings") {
    return (
      <SettingsScreen
        profile={profile}
        profileLoading={onlineLoading}
        busy={onlineBusy}
        error={onlineError}
        onBack={() => setView("home")}
        onSaveProfile={(displayName) => void handleProfileSave(displayName)}
      />
    );
  }

  return (
    <HomeScreen
      hasLocalGame={Boolean(game)}
      hasOnlineAlert={hasOnlineAlert}
      onLocalGame={() => setView(game ? "local-game" : "local-setup")}
      onOnlineGame={() => setView("online-games")}
      onFriends={() => setView("friends")}
      onSettings={() => setView("settings")}
    />
  );
}

function getViewportSize(): ViewportSize {
  if (typeof window === "undefined") {
    return {
      width: Number.POSITIVE_INFINITY,
      height: Number.POSITIVE_INFINITY,
      rootFontSizePx: 16
    };
  }

  const rootFontSizePx = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize);

  return {
    width: window.innerWidth,
    height: window.innerHeight,
    rootFontSizePx: Number.isFinite(rootFontSizePx) && rootFontSizePx > 0 ? rootFontSizePx : 16
  };
}

function useViewportSize(): ViewportSize {
  const [viewportSize, setViewportSize] = useState<ViewportSize>(() => getViewportSize());

  useEffect(() => {
    const updateViewportSize = () => setViewportSize(getViewportSize());

    updateViewportSize();
    window.addEventListener("resize", updateViewportSize);
    window.addEventListener("orientationchange", updateViewportSize);

    return () => {
      window.removeEventListener("resize", updateViewportSize);
      window.removeEventListener("orientationchange", updateViewportSize);
    };
  }, []);

  return viewportSize;
}

const emptyFriendsState: FriendsState = {
  friends: [],
  incoming: [],
  outgoing: []
};

function isOnlineView(view: AppView): boolean {
  return view === "online-games" || view === "online-create" || view === "online-join" || view === "friends";
}

async function loadOnlineDashboard(profileId: string): Promise<OnlineDashboardData> {
  const [friendsState, currentRooms, publicRooms, roomInvites] = await Promise.all([
    loadFriendsState(profileId),
    loadCurrentRooms(profileId),
    loadPublicRooms(),
    loadRoomInvites(profileId)
  ]);

  return {
    friendsState,
    currentRooms,
    publicRooms,
    roomInvites
  };
}

type MenuSection = "online" | "friends" | "settings";

function menuSectionForView(view: AppView): MenuSection {
  return view === "friends" ? "friends" : "online";
}

function LoadingDice({ label }: { label: string }): ReactElement {
  return (
    <div className="menu-loading" role="status">
      <div className="splash-dice" aria-hidden="true">
        <span className="splash-die" /><span className="splash-die" /><span className="splash-die" /><span className="splash-die" />
      </div>
      <strong>{label}</strong>
    </div>
  );
}

function OnlineLoadingScreen({ section, onBack }: { section: MenuSection; onBack: () => void }): ReactElement {
  return (
    <OnlineFrame title={section === "friends" ? "Friends" : "Online"} section={section} onBack={onBack}>
      <LoadingDice label="Connecting…" />
    </OnlineFrame>
  );
}

function OnlineSetupNeeded({ section, onBack }: { section: MenuSection; onBack: () => void }): ReactElement {
  return (
    <OnlineFrame title="Online unavailable" section={section} onBack={onBack}>
      <p className="setup-copy">You can still play a local game.</p>
    </OnlineFrame>
  );
}

function ProfileGate({
  section,
  initialName,
  busy,
  error,
  onBack,
  onSubmit
}: {
  section: MenuSection;
  initialName: string;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSubmit: (displayName: string) => void;
}): ReactElement {
  const [displayName, setDisplayName] = useState(initialName);

  useEffect(() => {
    setDisplayName(initialName);
  }, [initialName]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(displayName);
  };

  return (
    <OnlineFrame title="Choose a username" section={section} onBack={onBack}>
      {error ? <p className="setup-warning" role="alert">{error}</p> : null}
      <p className="setup-copy">Friends and opponents will see this name.</p>
      <form className="online-card profile-gate-form" onSubmit={handleSubmit}>
        <input
          aria-label="Username"
          maxLength={32}
          placeholder="Username"
          autoComplete="nickname"
          value={displayName}
          onChange={(event) => setDisplayName(event.currentTarget.value)}
        />
        <button className="primary-button" data-tone="green" type="submit" disabled={busy || !displayName.trim()}>
          {busy ? "Saving…" : "Continue"}
        </button>
      </form>
    </OnlineFrame>
  );
}

function HomeScreen({
  hasLocalGame,
  hasOnlineAlert,
  onLocalGame,
  onOnlineGame,
  onFriends,
  onSettings
}: {
  hasLocalGame: boolean;
  hasOnlineAlert: boolean;
  onLocalGame: () => void;
  onOnlineGame: () => void;
  onFriends: () => void;
  onSettings: () => void;
}): ReactElement {
  return (
    <main className="home-menu-screen">
      <section className="home-menu-board" aria-labelledby="home-title">
        <header className="home-menu-header">
          <svg className="home-menu-etchings" viewBox="0 0 300 136" aria-hidden="true" focusable="false">
            <defs>
              <g id="home-etched-die">
                <rect x="-13" y="-13" width="26" height="26" rx="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <circle cx="-6" cy="-6" r="1.7" /><circle cx="6" cy="6" r="1.7" />
                <circle cx="6" cy="-6" r="1.7" /><circle cx="-6" cy="6" r="1.7" />
              </g>
            </defs>
            <use href="#home-etched-die" transform="translate(39 34) rotate(-23)" />
            <g transform="translate(32 89) rotate(-17)"><use href="#home-etched-die" /><circle r="1.7" /></g>
            <g transform="translate(264 34) rotate(25)"><use href="#home-etched-die" /><circle r="1.7" /></g>
            <use href="#home-etched-die" transform="translate(266 86) rotate(11)" />
          </svg>
          <h1 id="home-title"><img src={logoUrl} alt="Disuko" width="1536" height="1024" /></h1>
        </header>
        <nav className="home-menu-actions" aria-label="Main menu">
          <button className="home-menu-key is-local" type="button" onClick={onLocalGame} aria-label={hasLocalGame ? "Local, resume saved game" : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
              <path d="M1.5 10.8 10.6 2a2 2 0 0 1 2.8 0l9.1 8.8a1.2 1.2 0 0 1-.8 2.1H20V21a1.3 1.3 0 0 1-1.3 1.3H15v-6.5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6.5H5.3A1.3 1.3 0 0 1 4 21v-8.1H2.3a1.2 1.2 0 0 1-.8-2.1Z" />
            </svg>
            Local
            {hasLocalGame && (
              <span className="home-menu-alert is-resume" aria-hidden="true">
                <svg viewBox="0 0 12 12" focusable="false" fill="currentColor"><path d="M3.2 1.6v8.8L10.4 6Z" /></svg>
              </span>
            )}
          </button>
          <button className="home-menu-key is-online" type="button" onClick={onOnlineGame} aria-label={hasOnlineAlert ? "Online, action needed" : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="12" cy="12" r="10" /><ellipse cx="12" cy="12" rx="4.4" ry="10" /><path d="M2 12h20M4 6.5h16M4 17.5h16" />
            </svg>
            Online
            {hasOnlineAlert && <span className="home-menu-alert" aria-hidden="true">!</span>}
          </button>
          <button className="home-menu-key is-friends" type="button" onClick={onFriends}>
            <svg viewBox="0 0 28 24" aria-hidden="true" focusable="false" fill="currentColor">
              <circle cx="14" cy="6" r="4.2" /><circle cx="4.8" cy="8.6" r="3" /><circle cx="23.2" cy="8.6" r="3" />
              <path d="M7.3 22v-3.8a6.7 6.7 0 0 1 13.4 0V22ZM.3 19.7v-3a4.6 4.6 0 0 1 7.4-3.6 8.6 8.6 0 0 0-2.3 6.6Zm27.4 0h-5.1a8.6 8.6 0 0 0-2.3-6.6 4.6 4.6 0 0 1 7.4 3.6Z" />
            </svg>
            Friends
          </button>
          <button className="home-menu-key is-settings" type="button" onClick={onSettings}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
              <path fillRule="evenodd" d="m9.9 1-.5 2.5a8.8 8.8 0 0 0-1.8.8L5.4 2.9 2.9 5.4l1.4 2.2a8.8 8.8 0 0 0-.8 1.8L1 9.9v4.2l2.5.5c.2.6.5 1.3.8 1.8l-1.4 2.2 2.5 2.5 2.2-1.4c.6.3 1.2.6 1.8.8l.5 2.5h4.2l.5-2.5a8.8 8.8 0 0 0 1.8-.8l2.2 1.4 2.5-2.5-1.4-2.2c.3-.5.6-1.2.8-1.8l2.5-.5V9.9l-2.5-.5a8.8 8.8 0 0 0-.8-1.8l1.4-2.2-2.5-2.5-2.2 1.4a8.8 8.8 0 0 0-1.8-.8L14.1 1ZM12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z" />
            </svg>
            Settings
          </button>
        </nav>
      </section>
    </main>
  );
}

function OnlineFrame({
  title,
  section = "online",
  onBack,
  children
}: {
  title: string;
  section?: MenuSection;
  onBack: () => void;
  children: ReactNode;
}): ReactElement {
  const titleId = `${title.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}-title`;

  return (
    <main className="setup-screen online-screen menu-page" data-menu-section={section}>
      <section className="setup-panel online-panel" aria-labelledby={titleId}>
        <div className="online-heading">
          <img className="setup-logo" src={logoUrl} alt="Disuko" />
          <button className="secondary-button online-back" type="button" onClick={onBack}>
            Back
          </button>
        </div>
        <h1 id={titleId}>{title}</h1>
        {children}
      </section>
    </main>
  );
}

function OnlineGamesScreen({
  profile,
  rooms,
  invites,
  busy,
  error,
  onBack,
  onOpenRoom,
  onAcceptInvite,
  onDeclineInvite,
  onCreate,
  onJoin,
  onRefresh,
  onExit
}: {
  profile: DisukoProfileRow;
  rooms: CurrentRoomSummary[];
  invites: RoomInviteSummary[];
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onOpenRoom: (roomId: string) => void;
  onAcceptInvite: (invite: RoomInviteSummary) => void;
  onDeclineInvite: (invite: RoomInviteSummary) => void;
  onCreate: () => void;
  onJoin: () => void;
  onRefresh: () => void;
  onExit: (summary: CurrentRoomSummary) => void;
}): ReactElement {
  return (
    <OnlineFrame title="Online" onBack={onBack}>
      {error ? <p className="setup-warning" role="alert">{error}</p> : null}
      <div className="online-stack">
        <div className="online-action-row">
          <button className="primary-button" data-tone="green" type="button" disabled={busy} onClick={onCreate}>
            Create game
          </button>
          <button className="secondary-button" data-tone="blue" type="button" disabled={busy} onClick={onJoin}>
            Join game
          </button>
          <button className="secondary-button online-small-button" data-tone="yellow" type="button" disabled={busy} onClick={onRefresh}>
            Refresh
          </button>
        </div>
        {invites.length > 0 ? (
          <RoomInviteList
            invites={invites}
            disabled={busy}
            onAccept={onAcceptInvite}
            onDecline={onDeclineInvite}
          />
        ) : null}
        <CurrentGamesList
          rooms={rooms}
          profileId={profile.id}
          disabled={busy}
          onOpen={onOpenRoom}
          onExit={onExit}
        />
      </div>
    </OnlineFrame>
  );
}

function RoomInviteList({
  invites,
  disabled,
  onAccept,
  onDecline
}: {
  invites: RoomInviteSummary[];
  disabled: boolean;
  onAccept: (invite: RoomInviteSummary) => void;
  onDecline: (invite: RoomInviteSummary) => void;
}): ReactElement {
  return (
    <section className="online-card">
      <div className="online-card-title-row">
        <h2>Invites</h2>
        <span className="online-count-chip">{invites.length}</span>
      </div>
      <div className="online-list">
        {invites.map((invite) => (
          <article className="online-list-item" key={invite.invite.id}>
            <div>
              <strong>{invite.sender?.display_name ?? "Game invite"}</strong>
            </div>
            <div className="online-item-actions">
              <button className="primary-button online-small-button" data-tone="green" type="button" disabled={disabled} onClick={() => onAccept(invite)}>
                Accept
              </button>
              <button className="secondary-button online-small-button" data-tone="red" type="button" disabled={disabled} onClick={() => onDecline(invite)}>
                Decline
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function OnlineJoinGameScreen({
  rooms,
  busy,
  error,
  onBack,
  onJoinByCode,
  onJoinRoom,
  onRefresh
}: {
  rooms: PublicRoomSummary[];
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onJoinByCode: (joinCode: string) => void;
  onJoinRoom: (roomId: string) => void;
  onRefresh: () => void;
}): ReactElement {
  const [joinCode, setJoinCode] = useState("");

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onJoinByCode(joinCode);
  };

  return (
    <OnlineFrame title="Join game" onBack={onBack}>
      {error ? <p className="setup-warning" role="alert">{error}</p> : null}
      <div className="online-stack">
        <section className="online-card">
          <h2>Join by code</h2>
          <form className="online-inline-form" onSubmit={handleSubmit}>
            <input
              aria-label="Room code"
              placeholder="Room code"
              value={joinCode}
              onChange={(event) => setJoinCode(event.currentTarget.value.toUpperCase())}
            />
            <button className="primary-button" data-tone="blue" type="submit" disabled={busy || !joinCode.trim()}>
              Join
            </button>
          </form>
        </section>
        <section className="online-card">
          <div className="online-card-title-row">
            <h2>Open games</h2>
            <button className="secondary-button online-small-button" data-tone="yellow" type="button" disabled={busy} onClick={onRefresh}>
              Refresh
            </button>
          </div>
          {rooms.length === 0 ? <p className="online-empty">No open games.</p> : null}
          <div className="online-list">
            {rooms.map((summary) => (
              <article className="online-list-item" key={summary.room.id}>
                <div>
                  <strong>{summary.host ? `${summary.host.display_name}’s game` : "Open game"}</strong>
                  <span>{summary.joinedSeats}/{summary.room.player_count} seats filled</span>
                </div>
                <button className="secondary-button online-small-button" data-tone="green" type="button" disabled={busy} onClick={() => onJoinRoom(summary.room.id)}>
                  Join
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>
    </OnlineFrame>
  );
}

function FriendsScreen({
  profile,
  friendsState,
  busy,
  error,
  onBack,
  onSendRequest,
  onRespond
}: {
  profile: DisukoProfileRow;
  friendsState: FriendsState;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSendRequest: (friendCode: string) => void;
  onRespond: (request: FriendSummary, status: "accepted" | "declined" | "canceled") => void;
}): ReactElement {
  const [friendCode, setFriendCode] = useState("");

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSendRequest(friendCode);
    setFriendCode("");
  };

  return (
    <OnlineFrame title="Friends" section="friends" onBack={onBack}>
      {error ? <p className="setup-warning" role="alert">{error}</p> : null}
      <div className="online-stack">
        <section className="online-card">
          <div className="online-profile-row">
            <div>
              <span className="online-label">Username</span>
              <strong>{profile.display_name}</strong>
            </div>
            <div>
              <span className="online-label">Your friend code</span>
              <strong>{profile.friend_code}</strong>
            </div>
          </div>
          <form className="online-inline-form" onSubmit={handleSubmit}>
            <input
              aria-label="Friend’s code"
              placeholder="Friend’s code"
              value={friendCode}
              onChange={(event) => setFriendCode(event.currentTarget.value.toUpperCase())}
            />
            <button className="primary-button" data-tone="yellow" type="submit" disabled={busy || !friendCode.trim()}>
              Add
            </button>
          </form>
        </section>
        <section className="online-card">
          <h2>Your friends</h2>
          <FriendRequestList
            incoming={friendsState.incoming}
            outgoing={friendsState.outgoing}
            friends={friendsState.friends}
            disabled={busy}
            onRespond={async (request, status) => onRespond(request, status)}
          />
        </section>
      </div>
    </OnlineFrame>
  );
}

function SettingsScreen({
  profile,
  profileLoading,
  busy,
  error,
  onBack,
  onSaveProfile
}: {
  profile: DisukoProfileRow | null;
  profileLoading: boolean;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onSaveProfile: (displayName: string) => void;
}): ReactElement {
  const profileName = profile?.display_name ?? "";
  const [displayName, setDisplayName] = useState(profileName);

  useEffect(() => {
    setDisplayName(profileName);
  }, [profileName]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSaveProfile(displayName);
  };

  return (
    <OnlineFrame title="Settings" section="settings" onBack={onBack}>
      <div className="online-stack">
        <section className="online-card">
          <h2>Preferences</h2>
          <SoundToggle />
          <AnimationSpeedControl />
        </section>
        <section className="online-card">
          <h2>Online profile</h2>
          {!isSupabaseConfigured() ? (
            <p className="online-empty">Online profiles are unavailable.</p>
          ) : profileLoading ? (
            <LoadingDice label="Connecting…" />
          ) : (
            <>
              {error ? <p className="setup-warning" role="alert">{error}</p> : null}
              <form className="online-inline-form" onSubmit={handleSubmit}>
                <input
                  aria-label="Username"
                  placeholder="Username"
                  autoComplete="nickname"
                  maxLength={32}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.currentTarget.value)}
                />
                <button className="primary-button" data-tone="blue" type="submit" disabled={busy || !displayName.trim()}>
                  {busy ? "Saving…" : profile ? "Save" : "Create profile"}
                </button>
              </form>
              {profile ? (
                <div className="online-profile-row">
                  <div>
                    <span className="online-label">Friend code</span>
                    <strong>{profile.friend_code}</strong>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </OnlineFrame>
  );
}

function OnlineCreateGameScreen({
  profile,
  friends,
  busy,
  error,
  onBack,
  onCreate
}: {
  profile: DisukoProfileRow;
  friends: FriendSummary[];
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onCreate: (request: CreateGameRequest) => void;
}): ReactElement {
  type OnlineGuestSlot =
    | { kind: "disabled" }
    | { kind: "open" }
    | { kind: "friend"; profile: DisukoProfileRow }
    | { kind: "bot"; difficulty: BotDifficulty };

  const [guestSlots, setGuestSlots] = useState<OnlineGuestSlot[]>([
    { kind: "open" },
    { kind: "disabled" },
    { kind: "disabled" }
  ]);
  const [opponentRerollEnabled, setOpponentRerollEnabled] = useState(false);
  const [pickerIndex, setPickerIndex] = useState<number | null>(null);
  const enabledGuests = guestSlots.filter((slot) => slot.kind !== "disabled");
  const playerCount = (1 + enabledGuests.length) as 2 | 3 | 4;
  const invitedProfileIds = enabledGuests
    .filter((slot): slot is Extract<OnlineGuestSlot, { kind: "friend" }> => slot.kind === "friend")
    .map((slot) => slot.profile.id);
  let onlinePcNumber = 0;
  const botSeats = guestSlots.flatMap((slot, index) => {
    if (index === 0 || slot.kind !== "bot") return [];
    onlinePcNumber += 1;
    return [{ seatIndex: index + 1, difficulty: slot.difficulty, name: botDisplayName(slot.difficulty, onlinePcNumber) }];
  });
  const pcNumberForGuestSlot = (slotIndex: number) =>
    guestSlots.slice(0, slotIndex + 1).filter((slot) => slot.kind === "bot").length;
  const hasOpenSeats = enabledGuests.some((slot) => slot.kind === "open");

  const updateGuestSlot = (index: number, nextSlot: OnlineGuestSlot) => {
    setGuestSlots((currentSlots) => currentSlots.map((slot, slotIndex) => {
      if (slotIndex === index) return nextSlot;
      if (nextSlot.kind !== "disabled" && slotIndex < index && slot.kind === "disabled") return { kind: "open" };
      if (nextSlot.kind === "disabled" && slotIndex > index) return { kind: "disabled" };
      return slot;
    }));
  };

  const enableGuestSlot = (index: number) => {
    updateGuestSlot(index, { kind: "open" });
  };

  const removeGuestSlot = (index: number) => {
    if (index === 0) {
      updateGuestSlot(index, { kind: "open" });
      return;
    }

    updateGuestSlot(index, { kind: "disabled" });
  };

  const chooseFriend = (friendProfile: DisukoProfileRow | null) => {
    if (pickerIndex === null) {
      return;
    }

    updateGuestSlot(pickerIndex, friendProfile ? { kind: "friend", profile: friendProfile } : { kind: "open" });
    setPickerIndex(null);
  };

  const availableFriends = useMemo(() => {
    if (pickerIndex === null) {
      return friends;
    }

    const selectedIds = new Set(
      guestSlots.flatMap((slot, index) => index !== pickerIndex && slot.kind === "friend" ? [slot.profile.id] : [])
    );

    return friends.filter((friend) => !selectedIds.has(friend.profile.id));
  }, [friends, guestSlots, pickerIndex]);

  return (
    <OnlineFrame title="Create game" onBack={onBack}>
      {error ? <p className="setup-warning" role="alert">{error}</p> : null}
      <div className="online-stack">
        <section className="online-card create-game-card">
          <div className="create-slot-grid" aria-label="Player slots">
            <article className="create-slot is-you">
              <strong>{profile.display_name}</strong>
              <span>Host</span>
            </article>
            {guestSlots.map((slot, index) => (
              <article className={`create-slot is-${slot.kind} ${index === 0 ? "is-required-player" : ""}`} key={index}>
                {slot.kind !== "disabled" ? (
                  <>
                    <div className="create-slot-content">
                      <strong>
                        {slot.kind === "friend"
                          ? slot.profile.display_name
                          : slot.kind === "bot"
                            ? botDisplayName(slot.difficulty, pcNumberForGuestSlot(index))
                            : "Open seat"}
                      </strong>
                      <span>
                        {slot.kind === "friend" ? "Friend" : index === 0 ? "Human player" : `Player ${index + 2}`}
                      </span>
                    </div>
                    <div className={`seat-type-switch online-seat-switch ${index === 0 ? "is-player-only" : ""}`} role="group" aria-label={`Player ${index + 2} type`}>
                      <button
                        aria-pressed={slot.kind === "open" || slot.kind === "friend"}
                        className={slot.kind === "open" || slot.kind === "friend" ? "is-active" : ""}
                        type="button"
                        onClick={() => setPickerIndex(index)}
                      >
                        Player
                      </button>
                      {index > 0 ? (
                      <button
                        aria-pressed={slot.kind === "bot"}
                        className={slot.kind === "bot" ? "is-active" : ""}
                        type="button"
                        onClick={() => updateGuestSlot(index, {
                          kind: "bot",
                          difficulty: slot.kind === "bot" ? slot.difficulty : "medium"
                        })}
                      >
                        PC
                      </button>
                      ) : null}
                    </div>
                    {slot.kind === "bot" ? (
                      <BotDifficultySelector
                        value={slot.difficulty}
                        onChange={(difficulty) => updateGuestSlot(index, { kind: "bot", difficulty })}
                      />
                    ) : null}
                    {index > 0 ? (
                      <button
                        aria-label={`Remove Player ${index + 2} seat`}
                        className="create-slot-remove"
                        type="button"
                        onClick={() => removeGuestSlot(index)}
                      >
                        &times;
                      </button>
                    ) : null}
                  </>
                ) : (
                  <button className="create-slot-add" type="button" onClick={() => enableGuestSlot(index)}>
                    <strong>Add player {index + 2}</strong>
                  </button>
                )}
              </article>
            ))}
          </div>
          <label className={`tabletop-toggle ${opponentRerollEnabled ? "is-active" : ""}`}>
            <span>
              Reroll opponents’ dice
              <small>One action per die. Each die once per turn.</small>
            </span>
            <input
              type="checkbox"
              checked={opponentRerollEnabled}
              onChange={(event) => setOpponentRerollEnabled(event.currentTarget.checked)}
            />
            <span className="toggle-track" aria-hidden="true"><span /></span>
          </label>
          <div className="create-game-summary" aria-live="polite">
            <strong>{playerCount} players</strong>
            <span>{hasOpenSeats ? "Public lobby" : "Private lobby"}</span>
          </div>
          <button
            className="primary-button"
            data-tone="green"
            type="button"
            disabled={busy}
            onClick={() => onCreate({ playerCount, invitedProfileIds, botSeats, hasOpenSeats, opponentRerollEnabled })}
          >
            {busy ? "Creating…" : "Create game"}
          </button>
        </section>
      </div>
      {pickerIndex !== null ? (
        <FriendPicker
          friends={availableFriends}
          slotLabel={`Player ${pickerIndex + 2}`}
          disabled={busy}
          onChoose={chooseFriend}
          onClose={() => setPickerIndex(null)}
        />
      ) : null}
    </OnlineFrame>
  );
}

function FriendPicker({
  friends,
  slotLabel,
  disabled,
  onChoose,
  onClose
}: {
  friends: FriendSummary[];
  slotLabel: string;
  disabled: boolean;
  onChoose: (profile: DisukoProfileRow | null) => void;
  onClose: () => void;
}): ReactElement {
  return createPortal(
    <div className="friend-picker-backdrop menu-page menu-friends" data-menu-section="friends" role="dialog" aria-modal="true" aria-labelledby="friend-picker-title">
      <section className="friend-picker-panel">
        <h2 id="friend-picker-title">Choose {slotLabel.toLowerCase()}</h2>
        <button className="secondary-button" data-tone="yellow" type="button" disabled={disabled} onClick={() => onChoose(null)}>
          Leave seat open
        </button>
        <div className="online-list">
          {friends.map((friend) => (
            <article className="online-list-item" key={friend.profile.id}>
              <div>
                <strong>{friend.profile.display_name}</strong>
                <span>{friend.profile.friend_code}</span>
              </div>
              <button className="primary-button online-small-button" data-tone="green" type="button" disabled={disabled} onClick={() => onChoose(friend.profile)}>
                Select
              </button>
            </article>
          ))}
          {friends.length === 0 ? <p className="online-empty">No friends available.</p> : null}
        </div>
        <button className="secondary-button" type="button" onClick={onClose}>
          Cancel
        </button>
      </section>
    </div>,
    document.body
  );
}

function CurrentGamesList({
  rooms,
  profileId,
  disabled,
  onOpen,
  onExit
}: {
  rooms: CurrentRoomSummary[];
  profileId: string;
  disabled: boolean;
  onOpen: (roomId: string) => void;
  onExit: (summary: CurrentRoomSummary) => void;
}): ReactElement {
  return (
    <section className="online-card current-games-card">
      <div className="online-card-title-row">
        <h2>Your games</h2>
        <span className="online-count-chip">{rooms.length}</span>
      </div>
      {rooms.length === 0 ? <p className="online-empty">No games yet.</p> : null}
      <div className="online-list current-games-list">
        {rooms.map((summary) => {
          const status = currentRoomStatus(summary.room, profileId, summary.bots);
          const detail = currentRoomDetail(summary, profileId);

          return (
            <article className={`online-list-item current-game-item is-${status}`} key={summary.room.id}>
              <div className="current-game-main">
                <div className="current-game-title-row">
                  <strong>{currentRoomTitle(summary, profileId)}</strong>
                  <span className={`online-turn-pill is-${status}`}>{currentRoomStatusLabel(status)}</span>
                </div>
                {detail ? <span>{detail}</span> : null}
              </div>
              <div className="current-game-actions online-item-actions">
                <button
                  className="primary-button online-small-button"
                  data-tone={status === "your-turn" ? "green" : "blue"}
                  type="button"
                  disabled={disabled}
                  onClick={() => onOpen(summary.room.id)}
                >
                  Open
                </button>
                <button
                  className="secondary-button online-small-button online-resign-button"
                  data-tone="red"
                  type="button"
                  disabled={disabled}
                  onClick={() => onExit(summary)}
                >
                  {summary.room.status === "playing" ? "Resign" : summary.room.host_profile_id === profileId ? "Delete" : "Leave"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function currentRoomStatusLabel(status: ReturnType<typeof currentRoomStatus>): string {
  if (status === "your-turn") {
    return "Your turn";
  }

  if (status === "bot-turn") {
    return "PC turn";
  }

  if (status === "waiting") {
    return "Waiting";
  }

  if (status === "finished") {
    return "Finished";
  }

  return "Lobby";
}

function currentRoomTitle(summary: CurrentRoomSummary, profileId: string): string {
  const otherPlayers = summary.players
    .filter((player) => player.profile_id !== profileId)
    .map((player) => player.profile.display_name).concat(summary.bots.map((bot) => bot.display_name));

  if (otherPlayers.length > 0) {
    return `With ${otherPlayers.join(", ")}`;
  }

  if (summary.room.host_profile_id === profileId) {
    return "Your game";
  }

  return "Online game";
}

function currentRoomDetail(summary: CurrentRoomSummary, profileId: string): string {
  const status = currentRoomStatus(summary.room, profileId, summary.bots);

  if (status === "lobby") {
    return `${roomVisibilityLabel(summary.room.visibility)} · ${roomSeatCount(summary.players, summary.bots)}/${summary.room.player_count} seats filled`;
  }

  if (status === "finished") {
    return finishedRoomDetail(summary);
  }

  const turnNumber = summary.room.game_state?.turnNumber;

  if (status === "your-turn") {
    return turnNumber ? `Turn ${turnNumber}` : "";
  }

  if (status === "bot-turn") {
    const bot = activeRoomBot(summary.bots, summary.room.game_state);
    return bot ? `${bot.display_name}${turnNumber ? ` · Turn ${turnNumber}` : ""}` : "";
  }

  const activeProfileId = summary.room.turn_profile_id;
  const activePlayer = activeProfileId
    ? summary.players.find((player) => player.profile_id === activeProfileId)
    : undefined;

  return activePlayer
    ? `${activePlayer.profile.display_name}’s turn${turnNumber ? ` · Turn ${turnNumber}` : ""}`
    : "";
}

function finishedRoomDetail(summary: CurrentRoomSummary): string {
  if (summary.room.game_state?.phase === "draw") {
    return "Draw";
  }

  const winnerId = summary.room.game_state?.winnerId;

  if (!winnerId) {
    return "";
  }

  const winner = summary.room.game_state?.players.find((player) => player.id === winnerId);
  return `${winner?.name ?? "A player"} won`;
}

function FriendRequestList({
  friends,
  incoming,
  outgoing,
  disabled,
  onRespond
}: {
  friends: FriendSummary[];
  incoming: FriendSummary[];
  outgoing: FriendSummary[];
  disabled: boolean;
  onRespond: (request: FriendSummary, status: "accepted" | "declined" | "canceled") => Promise<void>;
}): ReactElement {
  return (
    <div className="online-list">
      {incoming.map((request) => (
        <article className="online-list-item" key={request.request.id}>
          <div>
            <strong>{request.profile.display_name}</strong>
            <span>Friend request</span>
          </div>
          <div className="online-item-actions">
            <button className="primary-button online-small-button" data-tone="green" type="button" disabled={disabled} onClick={() => void onRespond(request, "accepted")}>
              Accept
            </button>
            <button className="secondary-button online-small-button" data-tone="red" type="button" disabled={disabled} onClick={() => void onRespond(request, "declined")}>
              Decline
            </button>
          </div>
        </article>
      ))}
      {friends.map((friend) => (
        <article className="online-list-item" key={friend.request.id}>
          <div>
            <strong>{friend.profile.display_name}</strong>
            <span>{friend.profile.friend_code}</span>
          </div>
        </article>
      ))}
      {outgoing.map((request) => (
        <article className="online-list-item" key={request.request.id}>
          <div>
            <strong>{request.profile.display_name}</strong>
            <span>Request sent</span>
          </div>
          <button className="secondary-button online-small-button" type="button" disabled={disabled} onClick={() => void onRespond(request, "canceled")}>
            Cancel
          </button>
        </article>
      ))}
      {friends.length === 0 && incoming.length === 0 && outgoing.length === 0 ? (
        <p className="online-empty">No friends yet. Share your code to connect.</p>
      ) : null}
    </div>
  );
}

function OnlineRoomSession({
  roomId,
  profile,
  friends,
  onExit
}: {
  roomId: string;
  profile: DisukoProfileRow;
  friends: FriendSummary[];
  onExit: () => void;
}): ReactElement {
  const queue = useMemo(() => new RoomGameQueue(roomId, profile.id), [roomId, profile.id]);
  const { bundle, syncing, error: syncError } = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localError, setError] = useState<string | null>(null);
  const error = localError ?? syncError;
  const [showMenu, setShowMenu] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const autoStartAttemptKey = useRef<string | null>(null);
  const botTurnAttemptKey = useRef<string | null>(null);

  const refreshRoom = useCallback(async () => {
    try {
      await queue.refresh();
    } catch (caughtError) {
      setError(formatError(caughtError));
    }
  }, [queue]);

  useEffect(() => {
    let active = true;
    void refreshRoom().finally(() => { if (active) setLoading(false); });
    const unsubscribe = subscribeToRoom(roomId, () => { void refreshRoom(); });
    const refreshIfVisible = () => {
      if (document.visibilityState !== "hidden") {
        botTurnAttemptKey.current = null;
        void refreshRoom();
      }
    };
    window.addEventListener("online", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("online", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [roomId, refreshRoom]);

  const handleLeave = async () => {
    if (bundle?.room.host_profile_id === profile.id) {
      onExit();
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await leaveRoom(profile.id, roomId);
      onExit();
    } catch (caughtError) {
      setError(formatError(caughtError));
    } finally {
      setSaving(false);
    }
  };

  const handleRematch = async () => {
    if (!bundle) return;
    setSaving(true);
    setError(null);

    try {
      queue.accept(await rematchRoom(bundle));
    } catch (caughtError) {
      setError(formatError(caughtError));
      await refreshRoom();
    } finally {
      setSaving(false);
    }
  };

  const handleInvite = async (friendProfileId: string) => {
    setSaving(true);
    setError(null);

    try {
      await inviteFriendToRoom(roomId, profile.id, friendProfileId);
      await refreshRoom();
    } catch (caughtError) {
      setError(formatError(caughtError));
      await refreshRoom();
    } finally {
      setSaving(false);
    }
  };
  const handleCopyRoomCode = async () => {
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard access is unavailable in this browser.");
      }

      await navigator.clipboard.writeText(bundle?.room.room_code ?? "");
      setCodeCopied(true);
    } catch (caughtError) {
      setError(formatError(caughtError));
    }
  };


  useEffect(() => {
    const seatCount = bundle ? roomSeatCount(bundle.players, bundle.bots) : 0;

    if (!bundle || saving || bundle.room.status !== "lobby" || seatCount !== bundle.room.player_count) {
      return;
    }

    const attemptKey = `${bundle.room.id}:${bundle.room.state_version}:${seatCount}`;

    if (autoStartAttemptKey.current === attemptKey) {
      return;
    }

    autoStartAttemptKey.current = attemptKey;
    setSaving(true);
    setError(null);

    void startRoomIfReady(bundle)
      .then((nextBundle) => queue.accept(nextBundle))
      .catch(async (caughtError: unknown) => {
        setError(formatError(caughtError));
        await refreshRoom();
      })
      .finally(() => setSaving(false));
  }, [bundle, saving]);

  useEffect(() => {
    const game = bundle?.room.game_state;
    if (!bundle || !game || game.phase !== "playing" || saving || syncing || bundle.room.status !== "playing") return;
    const bot = activeRoomBot(bundle.bots, game);
    if (!bot || bundle.room.host_profile_id !== profile.id || bundle.room.turn_profile_id !== profile.id) return;
    const attemptKey = `${bundle.room.id}:${bundle.room.state_version}`;
    if (botTurnAttemptKey.current === attemptKey) return;
    const timer = window.setTimeout(() => {
      if (queue.getSnapshot().bundle?.room.game_state !== game) return;
      botTurnAttemptKey.current = attemptKey;
      const botTurn = runBotTurn(game, { difficulty: bot.difficulty });
      if (botTurn.actions.length === 0) {
        setError(`${bot.display_name} could not find a legal action.`);
        return;
      }
      queue.submit(game, botTurn.state);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [bundle, profile.id, queue, saving, syncing]);

  if (loading || !bundle) {
    return (
      <OnlineFrame title="Lobby" onBack={onExit}>
        {error ? <p className="setup-warning" role="alert">{error}</p> : <LoadingDice label="Loading room…" />}
      </OnlineFrame>
    );
  }

  if (!bundle.room.game_state || bundle.room.status === "lobby") {
    const seatedFriendIds = new Set(bundle.players.map((player) => player.profile_id));
    const pendingInvites = bundle.pendingInvites.filter((invite) => !seatedFriendIds.has(invite.invite.recipient_profile_id));
    const pendingInviteByRecipientId = new Map(pendingInvites.map((invite) => [invite.invite.recipient_profile_id, invite]));
    const emptySeatIndexes = Array.from({ length: bundle.room.player_count }, (_, seatIndex) => seatIndex).filter((seatIndex) => {
      return !bundle.players.some((player) => player.seat_index === seatIndex) && !bundle.bots.some((bot) => bot.seat_index === seatIndex);
    });
    const pendingInviteBySeatIndex = new Map(emptySeatIndexes.map((seatIndex, index) => [seatIndex, pendingInvites[index]]));
    const friendsNotSeated = friends.filter((friend) => !seatedFriendIds.has(friend.profile.id));
    const seatCount = roomSeatCount(bundle.players, bundle.bots);

    return (
      <main className="setup-screen online-screen menu-page" data-menu-section="online">
        <section className="setup-panel online-panel" aria-labelledby="room-title">
          <div className="online-heading">
            <img className="setup-logo" src={logoUrl} alt="Disuko" />
          </div>
          <h1 id="room-title">Lobby</h1>
          <p className="setup-copy">
            {roomVisibilityLabel(bundle.room.visibility)} · {seatCount}/{bundle.room.player_count} seats filled
          </p>

          <div className="online-room-code">
            <div>
              <span>Room code</span>
              <code>{bundle.room.room_code}</code>
            </div>
            <button className="secondary-button online-small-button" data-tone="yellow" type="button" disabled={saving} onClick={() => void handleCopyRoomCode()}>
              {codeCopied ? "Copied" : "Copy"}
            </button>
          </div>
          {error ? <p className="setup-warning" role="alert">{error}</p> : null}

          <section className="online-card">
            <h2>Seats</h2>
            <div className="online-list">
              {Array.from({ length: bundle.room.player_count }, (_, seatIndex) => {
                const player = bundle.players.find((candidate) => candidate.seat_index === seatIndex);
                const bot = bundle.bots.find((candidate) => candidate.seat_index === seatIndex);
                const pendingInvite = pendingInviteBySeatIndex.get(seatIndex);

                return (
                  <article className={`online-list-item ${bot ? "is-bot-seat" : pendingInvite ? "is-pending-invite" : ""}`} key={seatIndex}>
                    <div>
                      <strong>{player?.profile.display_name ?? bot?.display_name ?? pendingInvite?.recipient.display_name ?? `Seat ${seatIndex + 1}`}</strong>
                      <span>{player ? playerIdForUiSeat(seatIndex) : bot ? `${botDifficultyLabel(bot.difficulty)} PC · ${playerIdForUiSeat(seatIndex)}` : pendingInvite ? "Invited" : "Open"}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="online-card">
            <h2>Invite friends</h2>
            <div className="online-list">
              {friendsNotSeated.map((friend) => {
                const pendingInvite = pendingInviteByRecipientId.get(friend.profile.id);

                return (
                  <article className={`online-list-item ${pendingInvite ? "is-pending-invite" : ""}`} key={friend.profile.id}>
                    <div>
                      <strong>{friend.profile.display_name}</strong>
                      <span>{friend.profile.friend_code}</span>
                    </div>
                    <button
                      className="secondary-button online-small-button"
                      data-tone="blue"
                      type="button"
                      disabled={saving || Boolean(pendingInvite)}
                      onClick={() => void handleInvite(friend.profile.id)}
                    >
                      {pendingInvite ? "Pending" : "Invite"}
                    </button>
                  </article>
                );
              })}
              {friends.length === 0 ? <p className="online-empty">No friends to invite.</p> : null}
              {friends.length > 0 && friendsNotSeated.length === 0 ? <p className="online-empty">All friends are seated.</p> : null}
            </div>
          </section>

          <div className="setup-actions">
            <button className="secondary-button" data-tone={bundle.room.host_profile_id === profile.id ? "blue" : "red"} type="button" disabled={saving} onClick={() => void handleLeave()}>
              {bundle.room.host_profile_id === profile.id ? "Back to games" : "Leave lobby"}
            </button>
            {seatCount === bundle.room.player_count ? (
              <span className="online-lobby-status" role="status">{saving ? "Starting…" : "Ready"}</span>
            ) : null}
          </div>
        </section>
      </main>
    );
  }

  const game = bundle.room.game_state;
  const onlineGame = game;
  const onlineSeat = bundle.players.find((player) => player.profile_id === profile.id);
  const onlinePlayerId = onlineSeat ? playerIdForSeat(onlineSeat.seat_index) : undefined;

  return (
    <GameScreen
      key={onlineGame.seed}
      game={onlineGame}
      onCommit={(next, base = game) => { setError(null); queue.submit(base, next); }}
      onSelection={(next) => { setError(null); queue.submit(game, next, true); }}
      onOpenMenu={() => setShowMenu(true)}
      onHeaderAction={onExit}
      onNewGame={onExit}
      onRematch={onlineSeat ? () => void handleRematch() : undefined}
      rematchBusy={saving}
      newGameLabel="Games"
      onlinePlayerId={onlinePlayerId}
      onlineSync={{ saving: saving || syncing, error }}
      canResolveOpeningRoll={bundle.room.turn_profile_id === profile.id}
      showOnlinePlayerNames
      suppressTurnPrompt
    >
      {showMenu ? (
        <MenuOverlay
          game={onlineGame}
          section="online"
          onResume={() => setShowMenu(false)}
          onNewGame={onExit}
          newGameLabel="Games"
        />
      ) : null}
    </GameScreen>
  );
}

function OnlineGameBanner({
  saving,
  status,
  error
}: {
  saving: boolean;
  status: string;
  error: string | null;
}): ReactElement {
  return (
    <aside className="online-game-banner" aria-live="polite">
      <strong>{status}</strong>
      {saving ? <span>Syncing.</span> : <span>Online game</span>}
      {error ? <em>{error}</em> : null}
    </aside>
  );
}

function roomVisibilityLabel(visibility: RoomVisibility): string {
  if (visibility === "public") {
    return "Public";
  }

  if (visibility === "friends") {
    return "Friends";
  }

  return "Private";
}

function playerIdForUiSeat(seatIndex: number): string {
  return `Player ${seatIndex + 1}`;
}

function profileErrorMessage(error: unknown): string {
  if (navigator.onLine === false) return "You’re offline. Reconnect to use your profile.";
  const message = formatError(error);
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  const serviceUnavailable = typeof status === "number" && (status === 402 || status >= 500);
  if (serviceUnavailable || /service for this project is restricted|anonymous sign-ins are disabled/i.test(message)) {
    return "Online play is temporarily unavailable.";
  }
  return message;
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "object" && error && "message" in error && typeof error.message === "string") {
    return error.message;
  }

  return "Something went wrong.";
}

function LocalSetupScreen({
  onStart,
  onCancel
}: {
  onStart: (options: SetupStartOptions) => void;
  onCancel?: () => void;
}): ReactElement {
  const [playerCount, setPlayerCount] = useState<2 | 3 | 4>(2);
  const [tabletopMode, setTabletopMode] = useState(false);
  const [opponentRerollEnabled, setOpponentRerollEnabled] = useState(false);
  const [seatControllers, setSeatControllers] = useState<PlayerController[]>([
    { kind: "human" },
    { kind: "bot", difficulty: "medium" },
    { kind: "human" },
    { kind: "human" }
  ]);
  const viewportSize = useViewportSize();
  const activeControllers = seatControllers.slice(0, playerCount);
  const hasBots = activeControllers.some((controller) => controller.kind === "bot");
  const tabletopViewportSupported = isTabletopViewportSupported({
    playerCount,
    viewportWidthPx: viewportSize.width,
    viewportHeightPx: viewportSize.height,
    rootFontSizePx: viewportSize.rootFontSizePx
  });
  const tabletopBlockedByViewport = playerCount >= 3 && !tabletopViewportSupported;
  const tabletopUnavailable = hasBots || tabletopBlockedByViewport;

  useEffect(() => {
    if (tabletopMode && tabletopUnavailable) {
      setTabletopMode(false);
    }
  }, [tabletopMode, tabletopUnavailable]);

  const updateSeatController = (seatIndex: number, controller: PlayerController) => {
    setSeatControllers((current) => current.map((value, index) => index === seatIndex ? controller : value));
  };

  const startConfiguredGame = () => {
    const playerControllers = seatControllers.slice(0, playerCount);
    let pcNumber = 0;
    const playerNames = playerControllers.map((controller, index) => {
      if (controller.kind === "bot") {
        pcNumber += 1;
        return botDisplayName(controller.difficulty, pcNumber);
      }
      return `Player ${index + 1}`;
    });

    onStart({ playerCount, tabletopMode, opponentRerollEnabled, playerNames, playerControllers });
  };

  return (
    <main className="setup-screen local-setup-screen menu-page" data-menu-section="local">
      <section className="setup-panel local-setup-panel" aria-labelledby="setup-title">
        <div className="online-heading">
          <img className="setup-logo" src={logoUrl} alt="Disuko" />
          {onCancel ? (
            <button className="secondary-button online-back" type="button" onClick={onCancel}>Back</button>
          ) : null}
        </div>
        <h1 id="setup-title">Local game</h1>

        <section className="setup-section" aria-labelledby="local-player-count-label">
          <div className="setup-section-heading">
            <strong id="local-player-count-label">Players</strong>
          </div>
          <div className="count-selector" role="group" aria-label="Player count">
            {[2, 3, 4].map((count) => (
              <button
                aria-pressed={playerCount === count}
                className={playerCount === count ? "is-active" : ""}
                key={count}
                type="button"
                onClick={() => setPlayerCount(count as 2 | 3 | 4)}
              >
                {count}
              </button>
            ))}
          </div>
        </section>

        <div className="seat-list" aria-label="Local player seats">
          {activeControllers.map((controller, seatIndex) => (
            <article
              className={`seat-card ${seatIndex === 0 ? "is-you" : ""} ${controller.kind === "bot" ? "is-bot" : ""}`}
              key={seatIndex}
              style={{ "--seat-color": playerColorCssVars[["blue", "red", "green", "yellow"][seatIndex] as PlayerColor] } as CSSProperties}
            >
              <div className="seat-card-heading">
                <strong>{seatIndex === 0 ? "You" : controller.kind === "bot" ? botDisplayName(controller.difficulty, activeControllers.slice(0, seatIndex + 1).filter((candidate) => candidate.kind === "bot").length) : `Player ${seatIndex + 1}`}</strong>
                <span className="seat-number" aria-label={`Seat ${seatIndex + 1}`}>P{seatIndex + 1}</span>
              </div>

              {seatIndex > 0 ? (
                <>
                  <div className="seat-type-switch" role="group" aria-label={`Player ${seatIndex + 1} type`}>
                    <button
                      aria-pressed={controller.kind === "human"}
                      className={controller.kind === "human" ? "is-active" : ""}
                      type="button"
                      onClick={() => updateSeatController(seatIndex, { kind: "human" })}
                    >
                      Human
                    </button>
                    <button
                      aria-pressed={controller.kind === "bot"}
                      className={controller.kind === "bot" ? "is-active" : ""}
                      type="button"
                      onClick={() => updateSeatController(seatIndex, {
                        kind: "bot",
                        difficulty: controller.kind === "bot" ? controller.difficulty : "medium"
                      })}
                    >
                      PC
                    </button>
                  </div>
                  {controller.kind === "bot" ? (
                    <BotDifficultySelector
                      value={controller.difficulty}
                      onChange={(difficulty) => updateSeatController(seatIndex, { kind: "bot", difficulty })}
                    />
                  ) : null}
                </>
              ) : null}
            </article>
          ))}
        </div>

        <label className={`tabletop-toggle ${opponentRerollEnabled ? "is-active" : ""}`}>
          <span>
            Reroll opponents’ dice
            <small>One action per die. Each die once per turn.</small>
          </span>
          <input
            type="checkbox"
            checked={opponentRerollEnabled}
            onChange={(event) => setOpponentRerollEnabled(event.currentTarget.checked)}
          />
          <span className="toggle-track" aria-hidden="true"><span /></span>
        </label>

        <label className={`tabletop-toggle ${tabletopMode ? "is-active" : ""} ${tabletopUnavailable ? "is-disabled" : ""}`}>
          <span>
            Tabletop mode
            <small aria-live="polite">
              {hasBots ? "Requires all human players." : tabletopBlockedByViewport
                ? `Needs a larger screen for ${playerCount} players.`
                : "Turns each tray toward its player."}
            </small>
          </span>
          <input
            type="checkbox"
            checked={tabletopMode}
            disabled={tabletopUnavailable}
            onChange={(event) => setTabletopMode(event.currentTarget.checked)}
          />
          <span className="toggle-track" aria-hidden="true"><span /></span>
        </label>
        <details className="setup-rules">
          <summary>How to play</summary>
          <p>Place all your dice first. Finish a row, column, 2×3 box, or six of one number for an extra action.</p>
        </details>

        <div className="setup-actions">
          <button className="primary-button" data-tone="green" type="button" onClick={startConfiguredGame}>
            Start game
          </button>
        </div>
      </section>
    </main>
  );
}

function BotDifficultySelector({
  value,
  onChange
}: {
  value: BotDifficulty;
  onChange: (difficulty: BotDifficulty) => void;
}): ReactElement {
  return (
    <div className="difficulty-selector" role="group" aria-label="PC difficulty">
      {BOT_DIFFICULTIES.map((difficulty) => (
        <button
          aria-pressed={value === difficulty}
          className={value === difficulty ? "is-active" : ""}
          data-tone={DIFFICULTY_TONES[difficulty]}
          key={difficulty}
          type="button"
          onClick={() => onChange(difficulty)}
        >
          {botDifficultyLabel(difficulty)}
        </button>
      ))}
    </div>
  );
}

function GameScreen({
  game: latestGame,
  onPlaybackBusyChange,
  onlineSync,
  onCommit,
  onSelection = onCommit,
  onOpenMenu,
  onHeaderAction,
  onNewGame,
  onRematch,
  rematchBusy = false,
  newGameLabel = "New",
  onlinePlayerId,
  canResolveOpeningRoll = true,
  showOnlinePlayerNames = false,
  suppressTurnPrompt = false,
  children
}: {
  game: GameState;
  onPlaybackBusyChange?: (busy: boolean) => void;
  onlineSync?: { saving: boolean; error: string | null };
  onCommit: (game: GameState, base?: GameState) => void;
  onSelection?: (game: GameState) => void;
  onOpenMenu: () => void;
  onHeaderAction: () => void;
  onNewGame: () => void;
  onRematch?: () => void;
  rematchBusy?: boolean;
  newGameLabel?: string;
  onlinePlayerId?: string;
  canResolveOpeningRoll?: boolean;
  showOnlinePlayerNames?: boolean;
  suppressTurnPrompt?: boolean;
  children: ReactNode;
}): ReactElement {
  // Render the prior board until an observed action lands. Room updates can continue arriving meanwhile.
  const [game, setPresentedGame] = useState(latestGame);
  const receivedGame = useRef(latestGame);
  const pendingGames = useRef<GameState[]>([]);
  const [diceRendererReady, setDiceRendererReady] = useState(false);
  const [openRerollValue, setOpenRerollValue] = useState<DiceValue | null>(null);
  const [hasExplicitRerollSelection, setHasExplicitRerollSelection] = useState(false);
  const [dragPreview, setDragPreview] = useState<{ die: Die; x: number; y: number; cell: string | null } | null>(null);
  const [rerollAnimation, setRerollAnimation] = useState<RerollAnimation | null>(null);
  const [invalidMovePreview, setInvalidMovePreview] = useState<InvalidMovePreview | null>(null);
  const [conflictBlockerHighlight, setConflictBlockerHighlight] = useState<ConflictBlockerHighlight | null>(null);
  const [completionReward, setCompletionReward] = useState<CompletionReward | null>(null);
  const [winnerCelebration, setWinnerCelebration] = useState<WinnerCelebrationLayout | null>(null);
  const heardWinner = useRef(game.winnerId);
  useEffect(() => {
    if (game.winnerId && game.winnerId !== heardWinner.current) playTableCue("win");
    heardWinner.current = game.winnerId;
  }, [game.winnerId]);
  const [turnPromptOpen, setTurnPromptOpen] = useState(false);
  const [botDragAnimation, setBotDragAnimation] = useState<BotDragAnimation | null>(null);
  const [landingDieId, setLandingDieId] = useState<string | null>(null);
  const [trayFit, setTrayFit] = useState<{ level: 0 | 1 | 2; dieBoostPx: number }>(() => {
    const viewport = getViewportSize();

    // Level 0 is the roomy layout, 1 trims the trays, 2 also trims the header.
    const startCompact = !game.tabletopMode && game.players.length >= 3 && viewport.height <= COMPACT_TRAY_INITIAL_HEIGHT_PX;

    return { level: startCompact ? 1 : 0, dieBoostPx: 0 };
  });
  const compactTrayLayout = trayFit.level >= 1;
  const tightTrayLayout = trayFit.level === 2;
  const shellRef = useRef<HTMLElement | null>(null);
  // The screen size at which each layout last proved too cramped. A layout is not retried on the
  // same screen, so a misjudged estimate can never make the trays flip back and forth.
  const trayFitLatchRef = useRef<{ roomy: string | null; compact: string | null }>({ roomy: null, compact: null });
  const onCommitRef = useRef(onCommit);
  const invalidMovePreviewId = useRef(0);
  const invalidMovePreviewTimer = useRef<number | null>(null);
  const conflictBlockerHighlightId = useRef(0);
  const conflictBlockerHighlightTimer = useRef<number | null>(null);
  const completionRewardId = useRef(0);
  const completionRewardActive = useRef(false);
  const botDragAnimationId = useRef(0);
  const botDragAnimationTimer = useRef<number | null>(null);
  const landingDieTimer = useRef<number | null>(null);
  const landingBoardChangeSignature = useRef<string | null>(boardChangeAnimationSignature(game));
  const completionRewardQueue = useRef<QueuedCompletionReward[]>([]);
  const completionRewardSignature = useRef<string | null>(completionActionSignature(game));
  const trackedTurn = useRef<TrackedTurn>({
    seed: game.seed,
    turnNumber: game.turnNumber,
    currentPlayerIndex: game.currentPlayerIndex,
    phase: game.phase
  });
  const dragCandidate = useRef<{
    dieId: string;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    isDragging: boolean;
  } | null>(null);
  const clearDragListenersRef = useRef<(() => void) | null>(null);
  const stackLongPress = useRef<{
    pointerId: number;
    value: DiceValue;
    startX: number;
    startY: number;
    timer: number;
    fired: boolean;
  } | null>(null);
  const suppressNextClick = useRef(false);
  const handleDiceRendererReady = useCallback(() => setDiceRendererReady(true), []);
  const activePlayer = currentPlayer(game);
  const playingAction = Boolean(
    botDragAnimation || rerollAnimation || invalidMovePreview?.setDownFrom ||
    invalidMovePreview?.showsInvalidFeedback || conflictBlockerHighlight
  );
  useLayoutEffect(() => {
    onPlaybackBusyChange?.(playingAction);
    return () => onPlaybackBusyChange?.(false);
  }, [onPlaybackBusyChange, playingAction]);
  const isBotTurn = activePlayer.controller?.kind === "bot";
  const localHumanPlayers = game.players.filter((player) => player.controller?.kind !== "bot");
  const pinnedTrayPlayer = onlinePlayerId
    ? game.players.find((player) => player.id === onlinePlayerId) ?? activePlayer
    : isBotTurn
      ? localHumanPlayers[0] ?? activePlayer
      : activePlayer;
  const actionCountLabel = `${game.actionCredits} action${game.actionCredits === 1 ? "" : "s"}`;
  const isSoloHumanGame = !showOnlinePlayerNames && localHumanPlayers.length === 1;
  const onlineWaitingTurnLabel = showOnlinePlayerNames && onlinePlayerId && activePlayer.id !== onlinePlayerId
    ? `${activePlayer.name}'s turn`
    : null;
  const canUseTurnControls =
    game.phase === "playing" &&
    !playingAction &&
    !isBotTurn &&
    (!showOnlinePlayerNames || Boolean(onlinePlayerId && activePlayer.id === onlinePlayerId));
  const animatedBotRerollPlayer = rerollAnimation && !rerollAnimation.commitOnFinish
    ? game.players.find((player) => player.id === rerollAnimation.finalGame.lastAction?.playerId)
    : undefined;
  const winner = game.winnerId ? game.players.find((player) => player.id === game.winnerId) : undefined;
  const gameStatusLabel = game.phase === "opening"
    ? "Rolling for first turn"
    : game.phase === "draw"
      ? "Draw"
    : game.phase === "won"
      ? (winner ? `${winner.name} won` : "Game finished")
      : animatedBotRerollPlayer
        ? `${animatedBotRerollPlayer.name} is re-rolling.`
        : botDragAnimation
          ? `${activePlayer.name} is playing.`
          : isBotTurn
            ? `${activePlayer.name} is thinking.`
            : showOnlinePlayerNames
              ? onlineWaitingTurnLabel ?? "Your turn"
              : `${activePlayer.name}'s turn`;
  // A PC's turn is shown by its glowing tray and action plaque, not by a header message.
  const showStatusPill = !(game.phase === "playing" && isBotTurn);
  const activePlayerNumber = game.currentPlayerIndex + 1;
  const activePlayerColor = playerColorCssVars[activePlayer.color];
  const conflictDice = useMemo(() => conflictDieIds(game), [game]);
  const conflictCells = useMemo(() => conflictCellKeys(game), [game]);
  const completionRewardOverlay: BoardCompletionReward | null = completionReward
    ? {
        id: completionReward.id,
        activeKey:
          completionReward.phase === "highlight" ? completionReward.completedKeys[completionReward.activeIndex] : null,
        bonusActions: completionReward.phase === "bonus" ? completionReward.completedKeys.length : null,
        color: COMPLETION_FEEDBACK_COLOR,
        playerSlot: game.tabletopMode ? tabletopSlotForPlayer(game, completionReward.playerId) : undefined
      }
    : null;
  const recentMoveHighlights = useMemo(() => {
    const playerColors = new Map(game.players.map((player) => [player.id, player.color]));
    const highlights = new Map<string, PlayerColor>();

    recentBoardChangesForCurrentTurn(game).forEach((change) => {
      const color = playerColors.get(change.playerId);

      if (color) {
        highlights.set(change.dieId, color);
      }
    });

    return highlights;
  }, [game]);
  const selectedDie = game.dice.find((die) => game.selectedDieIds.includes(die.id));
  const selectedRerollDice = useMemo(() => {
    if (game.mode !== "reroll") return [];
    const selectedIds = new Set(game.selectedDieIds);
    return game.dice.filter((die) => selectedIds.has(die.id));
  }, [game]);
  const rerollTrayDice = rerollAnimation?.dice ?? selectedRerollDice;
  const rerollTrayPlayerId = rerollTrayDice[0]?.ownerId ?? activePlayer.id;
  const rerollTrayPlayer = game.players.find((player) => player.id === rerollTrayPlayerId) ?? activePlayer;
  const rerollTrayVisible = Boolean(rerollAnimation) || (game.mode === "reroll" && canUseTurnControls);
  const hiddenTrayDieIds = useMemo(
    () => {
      const ids = new Set(rerollTrayVisible ? rerollTrayDice.map((die) => die.id) : []);
      if (botDragAnimation) ids.add(botDragAnimation.die.id);
      return ids;
    },
    [botDragAnimation, rerollTrayDice, rerollTrayVisible]
  );
  const currentTrayGroups = useMemo(
    () => groupDiceByValue(offBoardDice(game, activePlayer.id)),
    [game, activePlayer.id]
  );
  const selectedDieIdSet = useMemo(() => new Set(game.selectedDieIds), [game.selectedDieIds]);
  const opponentRerollTargets = useMemo(() => {
    if (!canUseTurnControls || game.mode !== "reroll" || !game.opponentRerollEnabled) return new Set<string>();
    return new Set(game.dice.filter((die) => canRerollOpponentDie(game, die.id)).map((die) => die.id));
  }, [canUseTurnControls, game]);
  const transientDieId = dragPreview?.die.id ?? invalidMovePreview?.die.id ?? null;

  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  useEffect(() => {
    if (game.phase === "opening" || game.mode === "reroll" || isBotTurn || onlinePlayerId !== undefined) {
      void loadRerollDice3D();
      void preloadRollPhysics().catch(() => undefined);
    }
  }, [game.mode, isBotTurn, onlinePlayerId]);

  useEffect(() => {
    const signature = boardChangeAnimationSignature(game);

    if (!signature || signature === landingBoardChangeSignature.current) {
      return;
    }

    landingBoardChangeSignature.current = signature;
    const change = game.boardChanges[game.boardChanges.length - 1];
    const actor = game.lastAction ? game.players.find((player) => player.id === game.lastAction?.playerId) : undefined;
    if (shouldAnimateObservedAction(actor, onlinePlayerId)) return;

    if (landingDieTimer.current) {
      window.clearTimeout(landingDieTimer.current);
    }

    setLandingDieId(change.dieId);
    playTableCue("drop");
    landingDieTimer.current = window.setTimeout(() => {
      setLandingDieId((current) => (current === change.dieId ? null : current));
      landingDieTimer.current = null;
    }, animationMs(420));
  }, [game]);

  useEffect(() => () => {
    if (landingDieTimer.current) {
      window.clearTimeout(landingDieTimer.current);
    }
  }, []);

  useLayoutEffect(() => {
    if (receivedGame.current !== latestGame) {
      receivedGame.current = latestGame;
      pendingGames.current.push(latestGame);
    }
    if (playingAction) return;
    while (pendingGames.current[0] === game) pendingGames.current.shift();
    const next = pendingGames.current.shift();
    if (!next) return;

    const action = next.lastAction;
    const actor = next.players.find((player) => player.id === action?.playerId);
    if (game.seed !== next.seed || !shouldAnimateObservedAction(actor, onlinePlayerId)) {
      setPresentedGame(next);
      return;
    }

    if (action?.type === "reroll" && action.dieIds?.length && game.rngState !== next.rngState) {
      const ids = new Set(action.dieIds);
      const dice = game.dice.filter((die) => ids.has(die.id));
      if (dice.length) {
        setRerollAnimation({
          phase: "gathering",
          dice,
          finalGame: next,
          commitOnFinish: false,
          variant: rerollVariantFromKey([next.seed, next.turnNumber, next.rngState, ...ids].join(":"))
        });
        return;
      }
    }

    if (action?.dieId && (action.type === "place" || action.type === "move")) {
      const before = game.dice.find((die) => die.id === action.dieId);
      const after = next.dice.find((die) => die.id === action.dieId);
      if (before && after && isOnBoard(after) && (before.row !== after.row || before.col !== after.col)) {
        const shell = shellRef.current;
        const from = shell?.querySelector<HTMLElement>(`[data-die-id="${CSS.escape(before.id)}"]`) ??
          shell?.querySelector<HTMLElement>(
            `[data-reroll-anchor-player-id="${CSS.escape(before.ownerId)}"] [data-dice-value-slot="${before.value}"] .die-face`
          );
        const to = shell?.querySelector<HTMLElement>(`.board-cell[data-row="${after.row}"][data-col="${after.col}"]`);
        if (from && to && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const rect = from.getBoundingClientRect();
          const durationMs = animationMs(OBSERVED_MOVE_MS);
          playTableCue("pickup");
          setBotDragAnimation({
            id: ++botDragAnimationId.current,
            durationMs,
            die: before,
            from: centerOfElement(from),
            to: centerOfElement(to),
            size: Math.min(rect.width, rect.height)
          });
          botDragAnimationTimer.current = window.setTimeout(() => {
            playTableCue("drop");
            setBotDragAnimation(null);
            setPresentedGame(next);
            botDragAnimationTimer.current = null;
          }, durationMs);
          return;
        }
        playTableCue("drop");
      }
    }
    setPresentedGame(next);
  }, [latestGame, game, playingAction, onlinePlayerId]);

  useEffect(() => {
    if (!rerollAnimation) {
      return;
    }

    if (rerollAnimation.phase === "gathering") {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const timer = window.setTimeout(() => {
        setRerollAnimation((current) =>
          current?.phase === "gathering" ? { ...current, phase: "rolling" } : current
        );
      }, reducedMotion ? 80 : animationMs(REROLL_GATHER_DURATION_MS));
      return () => window.clearTimeout(timer);
    }

    if (rerollAnimation.phase === "rolling") {
      // The renderer advances to "landed" after sampling the actual final frame.
      return;
    }

    if (rerollAnimation.phase === "landed") {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const timer = window.setTimeout(() => {
        setRerollAnimation((current) => {
          if (!current || current.phase !== "landed") return current;
          const finalDiceById = new Map(current.finalGame.dice.map((die) => [die.id, die]));
          return {
            ...current,
            phase: "returning",
            dice: current.dice.map((die) => ({ ...(finalDiceById.get(die.id) ?? die) }))
          };
        });
      }, reducedMotion ? 120 : animationMs(REROLL_LAND_PAUSE_MS));
      return () => window.clearTimeout(timer);
    }

    const { commitOnFinish, finalGame } = rerollAnimation;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      if (commitOnFinish) {
        onCommitRef.current(finalGame, rerollAnimation.baseGame);
      } else {
        setPresentedGame(finalGame);
      }
      setRerollAnimation((current) => (current?.finalGame === finalGame ? null : current));
    }, reducedMotion ? 180 : animationMs(REROLL_RETURN_DURATION_MS));
    return () => window.clearTimeout(timer);
  }, [rerollAnimation?.phase]);

  useEffect(() => {
    return () => {
      if (botDragAnimationTimer.current) {
        window.clearTimeout(botDragAnimationTimer.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (game.tabletopMode || game.players.length < 3) {
      setTrayFit((current) => (current.level || current.dieBoostPx ? { level: 0, dieBoostPx: 0 } : current));
      return;
    }

    const shell = shellRef.current;

    if (!shell) {
      return;
    }

    let animationFrame = 0;

    const measureLayout = () => {
      const stage = shell.querySelector<HTMLElement>(".board-stage");
      const stageRect = stage?.getBoundingClientRect();

      if (!stageRect || stageRect.width < 1) {
        return;
      }

      // The board is a square fitted inside its stage, so it is height-limited
      // (and smaller than the screen allows) whenever the stage is wider than
      // it is tall. Compact trays hand that height back to the board, then
      // grow their dice again to use whatever height the board cannot.
      const spareHeight = stageRect.height - stageRect.width;
      const rootFontSize = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
      const maxDieBoost = COMPACT_TRAY_DIE_BOOST_MAX_REM * rootFontSize;
      const trayCount = game.players.length;
      const heightPerBoostPx = trayCount * TRAY_HEIGHT_PER_DIE_PX;
      // Compact trays whose dice cannot regain half their size are too cramped: go tight instead.
      const comfortableBoost = maxDieBoost / 2;
      const screenKey = `${shell.clientWidth}x${shell.clientHeight}:${trayCount}`;

      setTrayFit((current) => {
        const latch = trayFitLatchRef.current;

        if (current.level === 0) {
          if (spareHeight >= -2) return current;
          latch.roomy = screenKey;
          return { level: 1, dieBoostPx: 0 };
        }

        if (
          current.level === 1
          && latch.roomy !== screenKey
          && current.dieBoostPx >= maxDieBoost - 1
          && spareHeight >= COMPACT_TRAY_RELEASE_MARGIN_PX
        ) {
          return { level: 0, dieBoostPx: 0 };
        }

        const fittedBoost = current.dieBoostPx + spareHeight / heightPerBoostPx;

        if (current.level === 1 && fittedBoost < comfortableBoost) {
          latch.compact = screenKey;
          return { level: 2, dieBoostPx: 0 };
        }

        if (current.level === 2 && latch.compact !== screenKey) {
          // Leave the tight layout only when compact trays would be comfortable on this screen.
          const compactBoost = fittedBoost - TIGHT_HEADER_SAVING_PX / heightPerBoostPx;

          if (compactBoost >= comfortableBoost + 2) {
            return { level: 1, dieBoostPx: 0 };
          }
        }

        const dieBoostPx = Math.round(Math.min(maxDieBoost, Math.max(0, fittedBoost)) * 2) / 2;

        return Math.abs(dieBoostPx - current.dieBoostPx) < 0.5 ? current : { level: current.level, dieBoostPx };
      });
    };

    const queueMeasure = () => {
      if (animationFrame) {
        window.cancelAnimationFrame(animationFrame);
      }

      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = 0;
        measureLayout();
      });
    };

    queueMeasure();

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(queueMeasure);
    resizeObserver?.observe(shell);
    // The stage resizes whenever the trays do, which re-checks the fit after each adjustment.
    const boardStage = shell.querySelector<HTMLElement>(".board-stage");
    if (boardStage) resizeObserver?.observe(boardStage);
    window.addEventListener("resize", queueMeasure);
    window.addEventListener("orientationchange", queueMeasure);
    window.visualViewport?.addEventListener("resize", queueMeasure);

    return () => {
      if (animationFrame) {
        window.cancelAnimationFrame(animationFrame);
      }

      resizeObserver?.disconnect();
      window.removeEventListener("resize", queueMeasure);
      window.removeEventListener("orientationchange", queueMeasure);
      window.visualViewport?.removeEventListener("resize", queueMeasure);
    };
  }, [
    game.currentPlayerIndex,
    game.mode,
    game.players.length,
    game.selectedDieIds.length,
    game.tabletopMode,
    openRerollValue,
    currentTrayGroups.length
  ]);

  const clearInvalidMovePreview = () => {
    if (invalidMovePreviewTimer.current !== null) {
      window.clearTimeout(invalidMovePreviewTimer.current);
      invalidMovePreviewTimer.current = null;
    }

    setInvalidMovePreview(null);

    if (conflictBlockerHighlightTimer.current !== null) {
      window.clearTimeout(conflictBlockerHighlightTimer.current);
      conflictBlockerHighlightTimer.current = null;
    }

    setConflictBlockerHighlight(null);
  };

  const showConflictBlockerHighlight = (dieIds: string[], row: number, col: number, durationMs: number) => {
    if (conflictBlockerHighlightTimer.current !== null) {
      window.clearTimeout(conflictBlockerHighlightTimer.current);
      conflictBlockerHighlightTimer.current = null;
    }

    const uniqueDieIds = [...new Set(dieIds)];

    if (uniqueDieIds.length === 0) {
      setConflictBlockerHighlight(null);
      return;
    }

    const id = conflictBlockerHighlightId.current + 1;
    conflictBlockerHighlightId.current = id;
    setConflictBlockerHighlight({
      id,
      dieIds: uniqueDieIds,
      row,
      col,
      color: CONFLICT_BLOCKER_FEEDBACK_COLOR,
      messageColor: INVALID_MOVE_FEEDBACK_COLOR,
      playerSlot: game.tabletopMode ? tabletopSlotForPlayer(game, activePlayer.id) : undefined
    });
    conflictBlockerHighlightTimer.current = window.setTimeout(() => {
      setConflictBlockerHighlight((current) => (current?.id === id ? null : current));
      conflictBlockerHighlightTimer.current = null;
    }, durationMs);
  };

  const showCompletionReward = (reward: QueuedCompletionReward) => {
    completionRewardId.current += 1;
    completionRewardActive.current = true;
    setCompletionReward({
      id: completionRewardId.current,
      playerId: reward.playerId,
      completedKeys: reward.completedKeys,
      activeIndex: 0,
      phase: "highlight"
    });
  };

  const clearDragListeners = () => {
    clearDragListenersRef.current?.();
    clearDragListenersRef.current = null;
  };

  const clearDragState = () => {
    dragCandidate.current = null;
    setDragPreview(null);
    clearDragListeners();
  };

  const clearStackLongPress = () => {
    if (!stackLongPress.current) {
      return;
    }

    window.clearTimeout(stackLongPress.current.timer);
    stackLongPress.current = null;
  };

  useEffect(() => {
    return () => {
      if (invalidMovePreviewTimer.current !== null) {
        window.clearTimeout(invalidMovePreviewTimer.current);
      }

      if (conflictBlockerHighlightTimer.current !== null) {
        window.clearTimeout(conflictBlockerHighlightTimer.current);
      }

      clearStackLongPress();
      clearDragListeners();
    };
  }, []);

  useEffect(() => {
    completionRewardQueue.current = [];
    completionRewardActive.current = false;
    completionRewardSignature.current = completionActionSignature(game);
    setCompletionReward(null);
  }, [game.seed]);

  useEffect(() => {
    const signature = completionActionSignature(game);
    const lastAction = game.lastAction;

    if (!signature || signature === completionRewardSignature.current || !lastAction) {
      return;
    }

    completionRewardSignature.current = signature;

    const reward = {
      playerId: lastAction.playerId,
      completedKeys: [...lastAction.completedKeys]
    };

    if (completionRewardActive.current) {
      completionRewardQueue.current.push(reward);
      return;
    }

    showCompletionReward(reward);
  }, [game]);

  useEffect(() => {
    if (!completionReward) {
      return;
    }

    playTableCue(completionReward.phase === "highlight" ? "completion" : "bonus", completionReward.activeIndex);

    const timer = window.setTimeout(
      () => {
        setCompletionReward((current) => {
          if (!current || current.id !== completionReward.id) {
            return current;
          }

          if (current.phase === "highlight" && current.activeIndex < current.completedKeys.length - 1) {
            return {
              ...current,
              activeIndex: current.activeIndex + 1
            };
          }

          if (current.phase === "highlight") {
            return {
              ...current,
              phase: "bonus"
            };
          }

          const nextReward = completionRewardQueue.current.shift();

          if (nextReward) {
            completionRewardId.current += 1;
            return {
              id: completionRewardId.current,
              playerId: nextReward.playerId,
              completedKeys: nextReward.completedKeys,
              activeIndex: 0,
              phase: "highlight"
            };
          }

          completionRewardActive.current = false;
          return null;
        });
      },
      animationMs(completionReward.phase === "highlight" ? COMPLETION_HIGHLIGHT_MS : COMPLETION_BONUS_MS)
    );

    return () => window.clearTimeout(timer);
  }, [completionReward]);

  useEffect(() => {
    const previous = trackedTurn.current;
    const isDifferentGame = previous.seed !== game.seed;
    const didAdvanceTurn =
      !isDifferentGame &&
      game.phase === "playing" &&
      (previous.turnNumber !== game.turnNumber || previous.currentPlayerIndex !== game.currentPlayerIndex);
    const didFinishOpeningRoll = previous.phase === "opening" && game.phase === "playing";

    trackedTurn.current = {
      seed: game.seed,
      turnNumber: game.turnNumber,
      currentPlayerIndex: game.currentPlayerIndex,
      phase: game.phase
    };

    if (isDifferentGame || game.phase !== "playing") {
      setTurnPromptOpen(false);
      return;
    }

    if (didAdvanceTurn || didFinishOpeningRoll) {
      if (!isBotTurn) playTableCue("turn");
      clearDragState();
      setOpenRerollValue(null);
      setHasExplicitRerollSelection(false);
      clearStackLongPress();
      setTurnPromptOpen(!game.tabletopMode && !suppressTurnPrompt && !isBotTurn && !isSoloHumanGame);
    }
  }, [game.seed, game.turnNumber, game.currentPlayerIndex, game.phase, game.tabletopMode, suppressTurnPrompt, isBotTurn, isSoloHumanGame]);

  useEffect(() => {
    if (suppressTurnPrompt) {
      setTurnPromptOpen(false);
    }
  }, [suppressTurnPrompt]);

  useEffect(() => {
    if (canUseTurnControls) {
      return;
    }

    clearDragState();
    clearStackLongPress();
    setOpenRerollValue(null);
    setHasExplicitRerollSelection(false);
  }, [canUseTurnControls]);

  useEffect(() => {
    if (game.mode !== "reroll") {
      setOpenRerollValue(null);
      setHasExplicitRerollSelection(false);
      clearStackLongPress();
    }
  }, [game.mode]);

  useEffect(() => {
    setOpenRerollValue(null);
    setHasExplicitRerollSelection(false);
    clearStackLongPress();
  }, [activePlayer.id]);

  useEffect(() => {
    if (openRerollValue && !currentTrayGroups.some((group) => group.value === openRerollValue)) {
      setOpenRerollValue(null);
    }
  }, [currentTrayGroups, openRerollValue]);

  useLayoutEffect(() => {
    if (game.phase !== "won" || !winner) {
      setWinnerCelebration(null);
      return;
    }

    const updateWinnerCelebration = () => {
      const tray = shellRef.current?.querySelector<HTMLElement>(`[data-reroll-anchor-player-id="${winner.id}"] .dice-rail-groove`);
      const trayRect = tray?.getBoundingClientRect();
      const playerSlot = game.tabletopMode ? tabletopSlotForPlayer(game, winner.id) : "bottom";
      const fallbackX = window.innerWidth / 2;
      const fallbackY =
        playerSlot === "top"
          ? window.innerHeight * 0.12
          : playerSlot === "left" || playerSlot === "right"
            ? window.innerHeight / 2
            : window.innerHeight * 0.86;
      const playerIndex = game.players.findIndex((player) => player.id === winner.id);

      setWinnerCelebration({
        playerId: winner.id,
        playerNumber: playerIndex + 1,
        playerName: winner.name,
        color: playerColorCssVars[winner.color],
        playerSlot,
        trayX: trayRect ? trayRect.left + trayRect.width / 2 : fallbackX,
        trayY: trayRect ? trayRect.top + trayRect.height / 2 : fallbackY,
        trayWidth: trayRect?.width ?? 220,
        trayHeight: trayRect?.height ?? 84,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      });
    };

    updateWinnerCelebration();
    window.addEventListener("resize", updateWinnerCelebration);
    window.addEventListener("orientationchange", updateWinnerCelebration);

    return () => {
      window.removeEventListener("resize", updateWinnerCelebration);
      window.removeEventListener("orientationchange", updateWinnerCelebration);
    };
  }, [game, winner]);

  useEffect(() => {
    if (!openRerollValue) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (target instanceof Element && target.closest(".dice-tray, .stack-reroll-picker")) {
        return;
      }

      setOpenRerollValue(null);
    };

    document.addEventListener("pointerdown", handlePointerDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [openRerollValue]);

  const commitMode = (mode: ActionMode) => onSelection(setMode(game, mode));

  const handleOpenMenu = () => {
    clearInvalidMovePreview();
    onOpenMenu();
  };

  const handleHeaderAction = () => {
    clearInvalidMovePreview();
    onHeaderAction();
  };

  const handleNewGame = () => {
    clearInvalidMovePreview();
    onNewGame();
  };

  const handleRematch = onRematch
    ? () => {
        clearInvalidMovePreview();
        onRematch();
      }
    : undefined;

  const gameOverActions = (
    <GameOverActions
      onRematch={handleRematch}
      rematchBusy={rematchBusy}
      onNewGame={handleNewGame}
      newGameLabel={onlinePlayerId ? "Back to games" : "New game"}
      onClose={handleHeaderAction}
    />
  );

  const findRenderedDieCenter = (die: Die): ScreenPoint | null => {
    if (die.row !== null && die.col !== null) {
      const boardDie = document.querySelector<HTMLElement>(
        `.board-cell[data-row="${die.row}"][data-col="${die.col}"] .die-face`
      );

      if (boardDie) {
        return centerOfElement(boardDie);
      }
    }

    const dieElement = Array.from(document.querySelectorAll<HTMLElement>("[data-die-id]")).find(
      (element) =>
        element.dataset.dieId === die.id && !element.closest(".drag-preview, .invalid-return-preview")
    );

    return dieElement ? centerOfElement(dieElement) : null;
  };

  const findTrayCenter = (playerId: string): ScreenPoint | null => {
    const tray =
      document.querySelector<HTMLElement>(`.dice-tray[data-player-id="${playerId}"]`) ??
      document.querySelector<HTMLElement>(".dice-tray");

    return tray ? centerOfElement(tray) : null;
  };

  const showInvalidMoveReturn = (
    die: Die,
    from: ScreenPoint,
    to?: ScreenPoint | null,
    conflict?: { row: number; col: number; center: ScreenPoint; blockers: string[] }
  ) => {
    clearInvalidMovePreview();
    const destination = to ?? findRenderedDieCenter(die) ?? findTrayCenter(die.ownerId) ?? {
      x: from.x,
      y: from.y + window.innerHeight * 0.28
    };
    const start = conflict?.center ?? from;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const preview: InvalidMovePreview = {
      id: ++invalidMovePreviewId.current,
      durationMs: reduced ? 1 : animationMs(conflict ? INVALID_MOVE_ANIMATION_MS : INVALID_RETURN_DURATION_MS),
      die,
      returnKind: isOnBoard(die) ? "move" : "place",
      showsInvalidFeedback: Boolean(conflict),
      startX: start.x,
      startY: start.y,
      returnX: destination.x - start.x,
      returnY: destination.y - start.y
    };
    const startReturn = () => {
      playTableCue("drop");
      if (conflict) {
        showConflictBlockerHighlight(
          conflict.blockers, conflict.row, conflict.col,
          reduced ? INVALID_MOVE_REDUCED_FEEDBACK_MS : preview.durationMs
        );
        playTableCue("invalid");
      }
      setInvalidMovePreview(preview);
      invalidMovePreviewTimer.current = window.setTimeout(() => {
        setInvalidMovePreview(null);
        invalidMovePreviewTimer.current = null;
      }, preview.durationMs);
    };
    if (conflict && !reduced) {
      const durationMs = animationMs(INVALID_SET_DOWN_MS);
      setInvalidMovePreview({ ...preview, durationMs, showsInvalidFeedback: false, setDownFrom: from });
      invalidMovePreviewTimer.current = window.setTimeout(startReturn, durationMs);
    } else {
      startReturn();
    }
  };

  const selectedCountForGroup = (group: DiceValueGroup) =>
    group.dice.filter((die) => game.selectedDieIds.includes(die.id)).length;

  const setRerollStackCount = (group: DiceValueGroup, count: number) => {
    const nextCount = Math.max(0, Math.min(group.count, count));
    const selectedIds = new Set(game.selectedDieIds);

    group.dice.forEach((die) => selectedIds.delete(die.id));
    group.dice.slice(0, nextCount).forEach((die) => selectedIds.add(die.id));

    setHasExplicitRerollSelection(true);
    onSelection(setSelectedRerollDice(game, [...selectedIds]));
  };

  const setRerollDieSelected = (dieId: string, selected: boolean) => {
    if (rerollAnimation || game.mode !== "reroll") return;
    playTableCue("drop");
    const selectedIds = new Set(game.selectedDieIds);
    if (selected) {
      if (opponentRerollTargets.has(dieId)) selectedIds.clear();
      selectedIds.add(dieId);
    } else {
      selectedIds.delete(dieId);
    }
    setHasExplicitRerollSelection(true);
    setOpenRerollValue(null);
    onSelection(setSelectedRerollDice(game, [...selectedIds]));
  };

  const handleTrayGroup = (group: DiceValueGroup, player: Player) => {
    if (!canUseTurnControls) {
      return;
    }

    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }

    if (game.mode === "reroll") {
      const nextDie = group.dice.find(
        (die) =>
          !selectedDieIdSet.has(die.id) &&
          (die.ownerId === activePlayer.id || canRerollOpponentDie(game, die.id))
      );
      if (nextDie) {
        if (nextDie.ownerId === activePlayer.id) setRerollDieSelected(nextDie.id, true);
        else {
          setHasExplicitRerollSelection(true);
          onSelection(setSelectedRerollDice(game, [nextDie.id]));
        }
      }
      return;
    }

    if (player.id !== activePlayer.id) {
      return;
    }

    playTableCue("pickup");
    onSelection(selectDie(setMode(game, "place"), group.representativeDie.id));
  };

  const handleRerollStackPointerDown = (event: ReactPointerEvent<HTMLElement>, group: DiceValueGroup) => {
    if (!canUseTurnControls || game.mode !== "reroll" || isGameOver(game)) {
      return;
    }

    clearStackLongPress();

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The timer still handles the hold if pointer capture is unavailable.
    }

    stackLongPress.current = {
      pointerId: event.pointerId,
      value: group.value,
      startX: event.clientX,
      startY: event.clientY,
      timer: window.setTimeout(() => {
        const current = stackLongPress.current;

        if (!current || current.pointerId !== event.pointerId || current.value !== group.value) {
          return;
        }

        current.fired = true;
        suppressNextClick.current = true;
        setRerollStackCount(group, group.count);
        setOpenRerollValue(null);
        window.setTimeout(() => {
          suppressNextClick.current = false;
        }, 0);
      }, REROLL_STACK_LONG_PRESS_MS),
      fired: false
    };
  };

  const handleRerollStackPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = stackLongPress.current;

    if (!current || current.pointerId !== event.pointerId) {
      return;
    }

    const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);

    if (distance >= DRAG_THRESHOLD_PX) {
      clearStackLongPress();
    }
  };

  const handleRerollStackPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const current = stackLongPress.current;

    if (!current || current.pointerId !== event.pointerId) {
      return;
    }

    const fired = current.fired;
    clearStackLongPress();

    if (fired) {
      event.preventDefault();
      suppressNextClick.current = true;
      window.setTimeout(() => {
        suppressNextClick.current = false;
      }, 0);
    }
  };

  const handleRerollStackPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    if (stackLongPress.current?.pointerId === event.pointerId) {
      clearStackLongPress();
    }
  };

  const handleBoardDie = (die: Die) => {
    if (!canUseTurnControls) {
      return;
    }

    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }

    if (isGameOver(game)) {
      return;
    }

    if (game.mode === "reroll") {
      return;
    }

    if (conflictDice.has(die.id)) {
      onCommit(challengeViolation(game, die.id));
      return;
    }

    if (isOnBoard(die) && wasDieMovedThisTurn(game, die.id)) {
      return;
    }

    playTableCue("pickup");
    onSelection(selectDie(setMode(game, "move"), die.id));
  };

  const commitDieToCell = (
    die: Die,
    row: number,
    col: number,
    returnPath?: { from: ScreenPoint; to: ScreenPoint }
  ) => {
    const cellDie = getDieAt(game, row, col);

    if (cellDie?.id === die.id) {
      return;
    }

    if (cellDie) {
      const cell = document.querySelector<HTMLElement>(`.board-cell[data-row="${row}"][data-col="${col}"]`);
      const from = returnPath?.from ?? (cell ? centerOfElement(cell) : findRenderedDieCenter(die));

      showInvalidMoveReturn(die, from ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 }, returnPath?.to);
      return;
    }

    const moving = isOnBoard(die);
    const conflict = moving ? wouldMoveDieConflict(game, die.id, row, col) : wouldPlaceDieConflict(game, die.id, row, col);
    if (conflict) {
      const cell = shellRef.current?.querySelector<HTMLElement>(`.board-cell[data-row="${row}"][data-col="${col}"]`);
      if (cell) {
        const center = centerOfElement(cell);
        showInvalidMoveReturn(die, returnPath?.from ?? center, returnPath?.to, {
          row, col, center, blockers: conflictBlockerDieIds(game, die, row, col)
        });
      }
    }
    onCommit(moving ? moveDie(game, die.id, row, col) : placeDie(game, die.id, row, col));
  };

  const handleCell = (row: number, col: number) => {
    if (!canUseTurnControls) {
      return;
    }

    const cellDie = getDieAt(game, row, col);

    if (cellDie) {
      handleBoardDie(cellDie);
      return;
    }

    if (!selectedDie) {
      return;
    }

    if (game.mode === "move" && isOnBoard(selectedDie)) {
      commitDieToCell(selectedDie, row, col);
      return;
    }

    if (game.mode === "place" && !isOnBoard(selectedDie)) {
      commitDieToCell(selectedDie, row, col);
    }
  };

  const handleDiePointerDown = (event: ReactPointerEvent<HTMLElement>, die: Die) => {
    if (!canUseTurnControls || rerollAnimation || isGameOver(game)) {
      return;
    }

    if (game.mode === "reroll") {
      const isSelected = game.selectedDieIds.includes(die.id);
      const canDragOwnDie = die.ownerId === activePlayer.id && !isOnBoard(die);
      const canDragOpponentDie = canRerollOpponentDie(game, die.id);

      if (!isSelected && !canDragOwnDie && !canDragOpponentDie) return;
    }

    if (isOnBoard(die) && wasDieMovedThisTurn(game, die.id)) {
      return;
    }

    clearDragListeners();
    const origin = centerOfElement(event.currentTarget);
    dragCandidate.current = {
      dieId: die.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      isDragging: false
    };

    const handleDocumentPointerMove = (pointerEvent: PointerEvent) => handleDiePointerMove(pointerEvent);
    const handleDocumentPointerUp = (pointerEvent: PointerEvent) => handleDiePointerUp(pointerEvent);
    const handleDocumentPointerCancel = (pointerEvent: PointerEvent) => handleDiePointerCancel(pointerEvent);

    document.addEventListener("pointermove", handleDocumentPointerMove, { passive: false });
    document.addEventListener("pointerup", handleDocumentPointerUp, { passive: false });
    document.addEventListener("pointercancel", handleDocumentPointerCancel);
    clearDragListenersRef.current = () => {
      document.removeEventListener("pointermove", handleDocumentPointerMove);
      document.removeEventListener("pointerup", handleDocumentPointerUp);
      document.removeEventListener("pointercancel", handleDocumentPointerCancel);
    };

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Document listeners keep the drag alive if the source element cannot capture.
    }
  };

  const handleDiePointerMove = (event: DragPointerEvent) => {
    const candidate = dragCandidate.current;

    if (!candidate || candidate.pointerId !== event.pointerId) {
      return;
    }

    const die = game.dice.find((candidateDie) => candidateDie.id === candidate.dieId);

    if (!die) {
      clearDragState();
      return;
    }

    const distance = Math.hypot(event.clientX - candidate.startX, event.clientY - candidate.startY);

    if (!candidate.isDragging && distance < DRAG_THRESHOLD_PX) {
      return;
    }

    if (!candidate.isDragging) playTableCue("pickup");
    candidate.isDragging = true;
    event.preventDefault();
    const target = game.mode === "reroll" ? null
      : document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(".board-cell");
    setDragPreview({
      die, x: event.clientX, y: event.clientY,
      cell: target ? `${target.dataset.row}:${target.dataset.col}` : null
    });
  };

  const handleDiePointerUp = (event: DragPointerEvent) => {
    const candidate = dragCandidate.current;

    if (!candidate || candidate.pointerId !== event.pointerId) {
      return;
    }

    dragCandidate.current = null;
    clearDragListeners();

    if (!candidate.isDragging) {
      setDragPreview(null);
      return;
    }

    event.preventDefault();
    suppressNextClick.current = true;
    window.setTimeout(() => {
      suppressNextClick.current = false;
    }, 0);
    setDragPreview(null);

    const die = game.dice.find((candidateDie) => candidateDie.id === candidate.dieId);
    const releasePoint = { x: event.clientX, y: event.clientY };
    const originPoint = { x: candidate.originX, y: candidate.originY };
    const releaseElement = document.elementFromPoint(event.clientX, event.clientY);
    const target = releaseElement?.closest<HTMLElement>(".board-cell");
    const row = Number(target?.dataset.row);
    const col = Number(target?.dataset.col);

    if (!die) {
      return;
    }

    if (game.mode === "reroll" && !isOnBoard(die)) {
      const selected = game.selectedDieIds.includes(die.id);
      const droppedInRerollTray = Boolean(releaseElement?.closest(".floating-reroll-tray"));
      const droppedInOwnerTray = Boolean(
        releaseElement?.closest(`[data-reroll-anchor-player-id="${die.ownerId}"] .dice-rail-groove`)
      );
      const canAddDie = die.ownerId === activePlayer.id || canRerollOpponentDie(game, die.id);

      if (droppedInRerollTray && !selected && canAddDie) {
        setRerollDieSelected(die.id, true);
        return;
      }
      if (droppedInOwnerTray && selected) {
        setRerollDieSelected(die.id, false);
        return;
      }

      showInvalidMoveReturn(die, releasePoint, originPoint);
      return;
    }

    if (!target || !Number.isInteger(row) || !Number.isInteger(col)) {
      showInvalidMoveReturn(die, releasePoint, originPoint);
      return;
    }

    commitDieToCell(die, row, col, { from: releasePoint, to: originPoint });
  };

  const handleDiePointerCancel = (event: DragPointerEvent) => {
    if (dragCandidate.current?.pointerId !== event.pointerId) {
      return;
    }

    clearDragState();
  };

  const handleReroll = () => {
    if (!canUseTurnControls || rerollAnimation) {
      return;
    }

    if (game.mode !== "reroll") {
      setOpenRerollValue(null);
      setHasExplicitRerollSelection(false);
      clearStackLongPress();
      commitMode("reroll");
      return;
    }

    if (selectedRerollDice.length === 0) {
      return;
    }

    setOpenRerollValue(null);
    clearStackLongPress();
    const finalGame = rerollDice(game, selectedRerollDice.map((die) => die.id), { defaultToAll: false });
    const rollKey = [
      game.seed,
      game.turnNumber,
      game.rngState,
      activePlayer.id,
      ...selectedRerollDice.map((die) => die.id)
    ].join(":");
    setRerollAnimation({
      phase: "gathering",
      dice: selectedRerollDice.map((die) => ({ ...die })),
      finalGame,
      baseGame: game,
      commitOnFinish: true,
      variant: rerollVariantFromKey(rollKey)
    });
    setHasExplicitRerollSelection(false);
  };

  const handleCancelReroll = () => {
    if (!canUseTurnControls || rerollAnimation) {
      return;
    }

    setOpenRerollValue(null);
    setHasExplicitRerollSelection(false);
    clearStackLongPress();
    onSelection(setMode(game, "place"));
  };

  const board = (
    <Board
      game={game}
      conflictDice={conflictDice}
      conflictCells={conflictCells}
      recentMoveHighlights={recentMoveHighlights}
      draggingDieId={transientDieId}
      botDraggingDieId={botDragAnimation?.die.id ?? rerollAnimation?.dice.find(isOnBoard)?.id ?? null}
      landingDieId={landingDieId}
      completionReward={completionRewardOverlay}
      conflictBlockerHighlight={conflictBlockerHighlight}
      dropTarget={dragPreview?.cell ?? null}
      tabletopMode={game.tabletopMode}
      activePlayerColor={activePlayerColor}
      canInteract={canUseTurnControls && !isGameOver(game)}
      onCell={handleCell}
      onDie={handleBoardDie}
      onDiePointerDown={handleDiePointerDown}
      onDiePointerMove={handleDiePointerMove}
      onDiePointerUp={handleDiePointerUp}
      onDiePointerCancel={handleDiePointerCancel}
    />
  );

  const renderPlayerTray = (player: Player) => {
    const isActive = player.id === activePlayer.id;
    const isPinnedOnlineTray = Boolean(showOnlinePlayerNames && onlinePlayerId && player.id === onlinePlayerId);
    const offBoard = offBoardDice(game, player.id);
    const trayDice = offBoard.filter((die) => !hiddenTrayDieIds.has(die.id));
    const isOpponentRerollTarget = trayDice.some((die) => opponentRerollTargets.has(die.id));
    const trayMode = isActive || isOpponentRerollTarget ? game.mode : "place";
    const trayGroups = groupDiceByValue(trayDice);
    const disabled = !canUseTurnControls || Boolean(rerollAnimation) || (!isActive && !isOpponentRerollTarget) || isGameOver(game);
    const rerollReady = canUseTurnControls && !rerollAnimation && isActive && game.mode === "reroll" && game.selectedDieIds.length > 0;
    const playerActionCountLabel = isActive
      ? actionCountLabel
      : isOpponentRerollTarget
        ? "Choose one die"
      : isPinnedOnlineTray && onlineWaitingTurnLabel
        ? onlineWaitingTurnLabel
        : diceLeftLabel(offBoard.length);
    const trayClassName = [
      isActive ? "is-active-player" : "",
      showOnlinePlayerNames ? "is-online-tray" : ""
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <DiceTray
        groups={trayGroups}
        opponentRerollTargets={isActive ? undefined : opponentRerollTargets}
        selectedIds={canUseTurnControls && (isActive || isOpponentRerollTarget) ? selectedDieIdSet : new Set<string>()}
        player={player}
        mode={trayMode}
        draggingDieId={transientDieId}
        openRerollValue={isActive ? openRerollValue : null}
        actionCountLabel={playerActionCountLabel}
        rollLabel={game.mode === "reroll" ? "roll" : "re-roll"}
        rollColor={rerollReady ? "green" : "blue"}
        rollActive={rerollReady}
        rollDisabled={game.mode === "reroll" && !rerollReady}
        disabled={disabled}
        hidePlayerName={game.tabletopMode}
        showPlayerName={showOnlinePlayerNames || player.controller?.kind === "bot"}
        showActionControls={isActive}
        className={trayClassName}
        style={{ "--tray-player-color": playerColorCssVars[player.color] } as CSSProperties}
        onGroup={(group) => handleTrayGroup(group, player)}
        onRoll={handleReroll}
        onCancelReroll={handleCancelReroll}
        onSetRerollCount={setRerollStackCount}
        onRerollStackPointerDown={handleRerollStackPointerDown}
        onRerollStackPointerMove={handleRerollStackPointerMove}
        onRerollStackPointerUp={handleRerollStackPointerUp}
        onRerollStackPointerCancel={handleRerollStackPointerCancel}
        onDiePointerDown={handleDiePointerDown}
        onDiePointerMove={handleDiePointerMove}
        onDiePointerUp={handleDiePointerUp}
        onDiePointerCancel={handleDiePointerCancel}
      />
    );
  };

  return (
    <main
      aria-busy={!diceRendererReady}
      className={`game-shell ${game.tabletopMode ? "is-tabletop" : ""} ${isBotTurn ? "is-pc-turn" : ""} ${
        compactTrayLayout ? "has-compact-trays" : ""
      } ${tightTrayLayout ? "has-tight-trays" : ""} ${diceRendererReady ? "" : "is-dice-loading"}`}
      ref={shellRef}
      style={
        game.tabletopMode
          ? ({ "--active-player-color": activePlayerColor } as CSSProperties)
          : compactTrayLayout && trayFit.dieBoostPx > 0
            ? ({ "--tray-die-boost": `${trayFit.dieBoostPx}px` } as CSSProperties)
            : undefined
      }
    >
      <Suspense fallback={null}>
        <LiveDice3DLayer onReady={handleDiceRendererReady} />
      </Suspense>
      {!diceRendererReady ? (
        <div className="dice-render-loader" role="status" aria-live="polite">
          <img src={logoUrl} alt="Disuko" />
          <div className="splash-dice" aria-hidden="true">
            <span className="splash-die" /><span className="splash-die" /><span className="splash-die" /><span className="splash-die" />
          </div>
          <strong>Loading game table…</strong>
        </div>
      ) : null}
      {game.tabletopMode ? (
        <header className="tabletop-tools" aria-label="Game controls">
          <button className="round-icon" type="button" aria-label="Open menu" onClick={handleOpenMenu}>
            <span />
            <span />
            <span />
          </button>
          <button className="new-game-chip" type="button" onClick={handleHeaderAction}>
            {newGameLabel}
          </button>
        </header>
      ) : (
        <>
          <header className="game-header">
            <button className="round-icon" type="button" aria-label="Open menu" onClick={handleOpenMenu}>
              <span />
              <span />
              <span />
            </button>
            <div className="game-brand-stack">
              <img className="game-logo" src={logoUrl} alt="Disuko" />
              {/* Hidden rather than removed on a PC's turn, so the header keeps its height. */}
              <span className={`game-status-pill ${showStatusPill ? "" : "is-idle"}`} aria-live="polite">
                {showStatusPill ? gameStatusLabel : "\u00a0"}
              </span>
            </div>
            <button className="new-game-chip" type="button" onClick={handleHeaderAction}>
              {newGameLabel}
            </button>
          </header>

          <OpponentTrayStrip
            game={game}
            pinnedPlayer={pinnedTrayPlayer}
            activePlayer={activePlayer}
            hiddenDieId={transientDieId}
            hiddenDieIds={hiddenTrayDieIds}
            showPlayerNames={showOnlinePlayerNames}
            opponentRerollTargets={opponentRerollTargets}
            rerollingPlayerId={animatedBotRerollPlayer?.id}
            actionCountLabel={actionCountLabel}
            selectedIds={selectedDieIdSet}
            onGroup={handleTrayGroup}
            onDiePointerDown={handleDiePointerDown}
            onDiePointerMove={handleDiePointerMove}
            onDiePointerUp={handleDiePointerUp}
            onDiePointerCancel={handleDiePointerCancel}
          />

          <div className="board-stage">{board}</div>

          <div className="side-stack">
            <section className="control-dock" aria-label="Game controls">
              {renderPlayerTray(pinnedTrayPlayer)}
            </section>
          </div>
        </>
      )}

      {game.tabletopMode ? <TabletopPlayArea game={game} board={board} renderTray={renderPlayerTray} /> : null}

      {rerollTrayVisible ? (
        <FloatingRerollTray
          playerId={rerollTrayPlayerId}
          playerName={(animatedBotRerollPlayer ?? activePlayer).name}
          dice={rerollTrayDice}
          finalDice={rerollAnimation?.finalGame.dice}
          phase={rerollAnimation?.phase}
          onSettled={() => setRerollAnimation((current) =>
            current?.phase === "gathering" || current?.phase === "rolling"
              ? { ...current, phase: "landed" } : current
          )}
          playerColor={rerollTrayPlayer.color}
          variant={rerollAnimation?.variant ?? 0}
          launchSide={game.tabletopMode ? tabletopSlotForPlayer(game, activePlayer.id) : activePlayer.id === pinnedTrayPlayer.id ? "bottom" : "top"}
          tabletopSlot={game.tabletopMode ? tabletopSlotForPlayer(game, activePlayer.id) : undefined}
          canEdit={!rerollAnimation && canUseTurnControls}
          onDieClick={(die) => setRerollDieSelected(die.id, false)}
          onDiePointerDown={handleDiePointerDown}
          onDiePointerMove={handleDiePointerMove}
          onDiePointerUp={handleDiePointerUp}
          onDiePointerCancel={handleDiePointerCancel}
        />
      ) : null}

      {game.phase === "opening" && game.openingRoll ? (
        <OpeningRollTray
          game={game}
          canResolve={canResolveOpeningRoll}
          onComplete={() => onCommitRef.current(completeOpeningRoll(game), game)}
        />
      ) : null}
      {botDragAnimation ? (
        <div
          className="bot-drag-preview"
          style={
            {
              left: botDragAnimation.from.x,
              top: botDragAnimation.from.y,
              animationDuration: `${botDragAnimation.durationMs}ms`,
              width: botDragAnimation.size,
              height: botDragAnimation.size,
              "--bot-drag-x": String(botDragAnimation.to.x - botDragAnimation.from.x) + "px",
              "--bot-drag-y": String(botDragAnimation.to.y - botDragAnimation.from.y) + "px"
            } as CSSProperties
          }
          aria-hidden="true"
        >
          <DieFace die={botDragAnimation.die} />
        </div>
      ) : null}

      {dragPreview ? (
        <div className="drag-preview" style={{ left: dragPreview.x, top: dragPreview.y }} aria-hidden="true">
          <DieFace die={dragPreview.die} compact />
        </div>
      ) : null}

      {invalidMovePreview ? (
        <>
          <div
            key={invalidMovePreview.id}
            className={`invalid-return-preview ${invalidMovePreview.setDownFrom ? "is-setting-down" : ""} ${
              invalidMovePreview.returnKind === "move" ? "is-board-move" : "is-placement"
            } ${invalidMovePreview.showsInvalidFeedback ? "is-invalid-feedback" : ""}`}
            style={
              {
                left: invalidMovePreview.startX,
                top: invalidMovePreview.startY,
                animationDuration: `${invalidMovePreview.durationMs}ms`,
                "--set-down-x": `${(invalidMovePreview.setDownFrom?.x ?? invalidMovePreview.startX) - invalidMovePreview.startX}px`,
                "--set-down-y": `${(invalidMovePreview.setDownFrom?.y ?? invalidMovePreview.startY) - invalidMovePreview.startY}px`,
                "--invalid-return-x": `${invalidMovePreview.returnX}px`,
                "--invalid-return-y": `${invalidMovePreview.returnY}px`
              } as CSSProperties
            }
            aria-hidden="true"
          >
            <DieFace die={invalidMovePreview.die} compact />
          </div>
        </>
      ) : null}

      {turnPromptOpen && game.phase === "playing" && !isBotTurn && !game.tabletopMode && !suppressTurnPrompt && !isSoloHumanGame ? (
        <TurnStartPrompt player={activePlayer} playerNumber={activePlayerNumber} onPlay={() => setTurnPromptOpen(false)} />
      ) : null}

      {winnerCelebration ? <WinnerCelebration layout={winnerCelebration} actions={gameOverActions} /> : null}
      {game.phase === "draw" ? <DrawAnnouncement actions={gameOverActions} /> : null}

      {onlineSync ? (
        <OnlineGameBanner
          status={gameStatusLabel}
          saving={onlineSync.saving}
          error={onlineSync.error}
        />
      ) : null}
      {children}
    </main>
  );
}

function TabletopPlayArea({
  game,
  board,
  renderTray
}: {
  game: GameState;
  board: ReactElement;
  renderTray: (player: Player) => ReactElement;
}): ReactElement {
  const activePlayer = currentPlayer(game);
  const slots = tabletopSlotsFor(game.players.length);

  return (
    <section className={`tabletop-play-area tabletop-count-${game.players.length}`} aria-label="Table top play area">
      <div className="tabletop-board-slot">{board}</div>
      {game.players.map((player, index) => {
        const slot = slots[index] ?? "bottom";
        const sideSlot = slot === "left" || slot === "right";

        return (
          <div
            className={`tabletop-tray-slot tabletop-slot-${slot} ${sideSlot ? "is-side" : ""} ${
              player.id === activePlayer.id ? "is-active" : ""
            }`}
            key={player.id}
            style={{ "--tray-player-color": playerColorCssVars[player.color] } as CSSProperties}
          >
            <div className="tabletop-tray-inner">{renderTray(player)}</div>
          </div>
        );
      })}
    </section>
  );
}

function tabletopSlotsFor(playerCount: number): TabletopSlot[] {
  if (playerCount === 2) {
    return ["bottom", "top"];
  }

  if (playerCount === 3) {
    return ["bottom", "left", "right"];
  }

  return ["bottom", "top", "left", "right"];
}

function tabletopSlotForPlayer(game: GameState, playerId: string): TabletopSlot {
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  const slots = tabletopSlotsFor(game.players.length);

  return slots[playerIndex] ?? "bottom";
}

function GameOverActions({
  onRematch,
  rematchBusy,
  onNewGame,
  newGameLabel,
  onClose
}: {
  onRematch?: () => void;
  rematchBusy: boolean;
  onNewGame: () => void;
  newGameLabel: string;
  onClose: () => void;
}): ReactElement {
  return (
    <div className="winner-actions">
      <button className="winner-close-button" type="button" aria-label="Close" onClick={onClose}>
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
        </svg>
      </button>
      <button className={onRematch ? "winner-secondary-button" : undefined} type="button" onClick={onNewGame}>
        {newGameLabel}
      </button>
      {onRematch ? (
        <button type="button" disabled={rematchBusy} onClick={onRematch}>
          {rematchBusy ? "Starting…" : "Rematch"}
        </button>
      ) : null}
    </div>
  );
}

function DrawAnnouncement({ actions }: { actions: ReactNode }): ReactElement {
  return (
    <div className="winner-celebration" aria-hidden={false}>
      <section className="winner-panel draw-panel" role="dialog" aria-labelledby="draw-title">
        <span className="winner-kicker">Game over</span>
        <strong id="draw-title">Draw!</strong>
        <p>No die can be placed.</p>
        {actions}
      </section>
    </div>
  );
}

function WinnerCelebration({
  layout,
  actions
}: {
  layout: WinnerCelebrationLayout;
  actions: ReactNode;
}): ReactElement {
  return (
    <div className="winner-celebration" aria-hidden={false}>
      <div className="winner-confetti-field" aria-hidden="true">
        {confettiPieces.map((piece) => (
          <span className="winner-confetti-piece" key={piece.id} style={confettiPieceStyle(piece, layout)} />
        ))}
      </div>
      <section
        className={`winner-panel faces-${layout.playerSlot}`}
        style={{ "--winner-color": layout.color } as CSSProperties}
        role="dialog"
        aria-labelledby="winner-title"
      >
        <svg className="winner-crown" viewBox="0 0 48 32" aria-hidden="true" focusable="false">
          <path d="M4 27 1.5 8.5l11.8 8L24 2l10.7 14.5 11.8-8L44 27Z" />
          <rect x="4" y="27" width="40" height="4" rx="1.6" />
        </svg>
        <span className="winner-kicker">Winner</span>
        <strong id="winner-title">{layout.playerName || `Player ${layout.playerNumber}`} won!</strong>
        {actions}
      </section>
    </div>
  );
}

function confettiPieceStyle(
  piece: (typeof confettiPieces)[number],
  layout: WinnerCelebrationLayout
): CSSProperties {
  const path = confettiPiecePath(piece, layout);

  return {
    "--confetti-start-x": `${path.startX}px`,
    "--confetti-start-y": `${path.startY}px`,
    "--confetti-end-x": `${path.endX}px`,
    "--confetti-end-y": `${path.endY}px`,
    "--confetti-color": piece.color,
    "--confetti-delay": `${piece.delayMs}ms`,
    "--confetti-duration": `${piece.durationMs}ms`,
    "--confetti-spin": `${piece.spinDeg}deg`,
    "--confetti-width": `${piece.widthRem}rem`,
    "--confetti-height": `${piece.heightRem}rem`
  } as CSSProperties;
}

function confettiPiecePath(
  piece: (typeof confettiPieces)[number],
  layout: WinnerCelebrationLayout
): { startX: number; startY: number; endX: number; endY: number } {
  const laneSpread = Math.max(160, layout.trayWidth * 1.18);
  const landingSpread = Math.max(54, Math.min(layout.trayWidth, layout.trayHeight * 2.4));
  const laneOffset = piece.laneOffset * laneSpread;
  const landingOffset = piece.landingOffset * landingSpread * 0.48;
  const offscreen = 32;

  if (layout.playerSlot === "top") {
    return {
      startX: clamp(layout.trayX + laneOffset, -offscreen, layout.viewportWidth + offscreen),
      startY: layout.viewportHeight + offscreen,
      endX: clamp(layout.trayX + landingOffset, -offscreen, layout.viewportWidth + offscreen),
      endY: layout.trayY
    };
  }

  if (layout.playerSlot === "left") {
    return {
      startX: layout.viewportWidth + offscreen,
      startY: clamp(layout.trayY + laneOffset, -offscreen, layout.viewportHeight + offscreen),
      endX: layout.trayX,
      endY: clamp(layout.trayY + landingOffset, -offscreen, layout.viewportHeight + offscreen)
    };
  }

  if (layout.playerSlot === "right") {
    return {
      startX: -offscreen,
      startY: clamp(layout.trayY + laneOffset, -offscreen, layout.viewportHeight + offscreen),
      endX: layout.trayX,
      endY: clamp(layout.trayY + landingOffset, -offscreen, layout.viewportHeight + offscreen)
    };
  }

  return {
    startX: clamp(layout.trayX + laneOffset, -offscreen, layout.viewportWidth + offscreen),
    startY: -offscreen,
    endX: clamp(layout.trayX + landingOffset, -offscreen, layout.viewportWidth + offscreen),
    endY: layout.trayY
  };
}

function completionActionSignature(game: GameState): string | null {
  const action = game.lastAction;

  if (!action || action.completedKeys.length === 0) {
    return null;
  }

  return [
    game.seed,
    game.turnNumber,
    game.boardChanges.length,
    action.type,
    action.playerId,
    action.dieId ?? "",
    action.completedKeys.join("|")
  ].join(":");
}

function boardChangeAnimationSignature(game: GameState): string | null {
  const change = game.boardChanges[game.boardChanges.length - 1];

  return change
    ? [game.seed, game.boardChanges.length, change.turnNumber, change.type, change.playerId, change.dieId].join(":")
    : null;
}

function completionSegmentsForKey(key: string, game: GameState): CompletionSegment[] {
  const [kind, rawIndex] = key.split(":");
  const index = Number(rawIndex);

  if (!Number.isInteger(index)) {
    return [];
  }

  if (kind === "row" && index >= 0 && index < BOARD_SIZE) {
    return [{ row: index, col: 0, rowSpan: 1, colSpan: BOARD_SIZE, outline: "area" }];
  }

  if (kind === "column" && index >= 0 && index < BOARD_SIZE) {
    return [{ row: 0, col: index, rowSpan: BOARD_SIZE, colSpan: 1, outline: "area" }];
  }

  if (kind === "box") {
    try {
      const cells = cellsForBox(index);
      const rows = cells.map((cell) => cell.row);
      const cols = cells.map((cell) => cell.col);
      const row = Math.min(...rows);
      const col = Math.min(...cols);

      return [
        {
          row,
          col,
          rowSpan: Math.max(...rows) - row + 1,
          colSpan: Math.max(...cols) - col + 1,
          outline: "area"
        }
      ];
    } catch {
      return [];
    }
  }

  if (kind === "value" && DICE_VALUES.includes(index as DiceValue)) {
    return game.dice
      .filter((die) => isOnBoard(die) && die.value === index)
      .map((die) => ({
        row: die.row as number,
        col: die.col as number,
        rowSpan: 1,
        colSpan: 1,
        outline: "die"
      }));
  }

  return [];
}

function conflictBlockerDieIds(game: GameState, die: Die, row: number, col: number): string[] {
  const targetBox = boxIndex(row, col);

  return game.dice
    .filter((candidate) => {
      if (candidate.id === die.id || !isOnBoard(candidate) || candidate.value !== die.value) {
        return false;
      }

      return (
        candidate.row === row ||
        candidate.col === col ||
        boxIndex(candidate.row as number, candidate.col as number) === targetBox
      );
    })
    .map((candidate) => candidate.id);
}

function dieOutlineSegmentsForIds(game: GameState, dieIds: string[]): CompletionSegment[] {
  const dieIdSet = new Set(dieIds);

  return game.dice
    .filter((die) => dieIdSet.has(die.id) && isOnBoard(die))
    .map((die) => ({
      row: die.row as number,
      col: die.col as number,
      rowSpan: 1,
      colSpan: 1,
      outline: "die"
    }));
}

function completionSegmentStyle(segment: CompletionSegment, color: string, index: number): CSSProperties {
  return {
    "--completion-color": color,
    "--completion-row": segment.row,
    "--completion-col": segment.col,
    "--completion-row-span": segment.rowSpan,
    "--completion-col-span": segment.colSpan,
    "--completion-trace-delay": `${index * 42}ms`
  } as CSSProperties;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function TurnStartPrompt({
  player,
  playerNumber,
  onPlay
}: {
  player: Player;
  playerNumber: number;
  onPlay: () => void;
}): ReactElement {
  return (
    <div className="turn-start-backdrop" role="dialog" aria-modal="true" aria-labelledby="turn-start-title">
      <section className={`turn-start-card turn-${player.color}`}>
        <span className="winner-kicker">Pass the device</span>
        <strong id="turn-start-title">Player {playerNumber}’s turn</strong>
        <button type="button" autoFocus onClick={onPlay}>
          Play
        </button>
      </section>
    </div>
  );
}

function diceLeftLabel(count: number): string {
  return `${count} ${count === 1 ? "die" : "dice"} left`;
}

function OpponentTrayStrip({
  game,
  pinnedPlayer,
  activePlayer,
  hiddenDieId,
  hiddenDieIds,
  showPlayerNames = false,
  opponentRerollTargets,
  rerollingPlayerId,
  actionCountLabel,
  selectedIds,
  onGroup,
  onDiePointerDown,
  onDiePointerMove,
  onDiePointerUp,
  onDiePointerCancel
}: {
  game: GameState;
  pinnedPlayer: Player;
  activePlayer: Player;
  hiddenDieId: string | null;
  hiddenDieIds: Set<string>;
  showPlayerNames?: boolean;
  opponentRerollTargets: ReadonlySet<string>;
  rerollingPlayerId?: string;
  actionCountLabel: string;
  selectedIds: Set<string>;
  onGroup: (group: DiceValueGroup, player: Player) => void;
  onDiePointerDown: (event: ReactPointerEvent<HTMLElement>, die: Die) => void;
  onDiePointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  const opponents = game.players.filter((player) => player.id !== pinnedPlayer.id);

  return (
    <section className="opponent-tray-zone" aria-label="Other players">
      {opponents.map((player) => {
        const playerIndex = game.players.findIndex((candidate) => candidate.id === player.id) + 1;
        const offBoard = offBoardDice(game, player.id);
        const trayDice = offBoard.filter((die) => !hiddenDieIds.has(die.id));
        const canReroll = trayDice.some((die) => opponentRerollTargets.has(die.id));
        const isActive = game.phase === "playing" && player.id === activePlayer.id;
        const isRerolling = rerollingPlayerId === player.id;
        const isBot = player.controller?.kind === "bot";
        // Shown in place of the difficulty label, so a status never changes the row's height.
        const status = canReroll ? "Choose one die"
          : isRerolling ? "Re-rolling"
          : player.id === game.winnerId ? "Winner"
          : "";
        const actionsLeft = isActive && !isRerolling ? game.actionCredits : 0;
        const rowClassName = [
          `opponent-tray-row opponent-${player.color}`,
          isActive ? "is-active-player" : ""
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <article
            className={rowClassName}
            data-reroll-anchor-player-id={player.id}
            key={player.id}
          >
            <div className="opponent-name-cell">
              {actionsLeft > 0 ? (
                <span className="opponent-action-plaque" role="img" aria-label={actionCountLabel}>
                  <b>{actionsLeft}</b>
                  <small>{actionsLeft === 1 ? "action" : "actions"}</small>
                </span>
              ) : null}
              <strong className="player-name-stack">
                {status ? (
                  <span className="opponent-status-label">{status}</span>
                ) : player.controller?.kind === "bot" ? (
                  <span className="bot-difficulty-label">{botDifficultyLabel(player.controller.difficulty)}</span>
                ) : null}
                <span>{showPlayerNames || isBot ? player.name : `Player ${playerIndex}`}</span>
                <span className="opponent-dice-chip" role="img" aria-label={diceLeftLabel(offBoard.length)}>
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <rect x="0.75" y="0.75" width="10.5" height="10.5" rx="2.6" />
                    <circle cx="3.9" cy="3.9" r="1.05" />
                    <circle cx="8.1" cy="8.1" r="1.05" />
                  </svg>
                  {offBoard.length}
                </span>
              </strong>
            </div>
            <DiceRail
              groups={groupDiceByValue(trayDice)}
              opponentRerollTargets={opponentRerollTargets}
              draggingDieId={hiddenDieId}
              emptyLabel="No dice"
              readOnly={!canReroll}
              className="opponent-dice-rail"
              selectedIds={selectedIds}
              onGroup={(group) => onGroup(group, player)}
              onDiePointerDown={onDiePointerDown}
              onDiePointerMove={onDiePointerMove}
              onDiePointerUp={onDiePointerUp}
              onDiePointerCancel={onDiePointerCancel}
            />
          </article>
        );
      })}
    </section>
  );
}

function Board({
  game,
  conflictDice,
  conflictCells,
  recentMoveHighlights,
  draggingDieId,
  botDraggingDieId,
  landingDieId,
  completionReward,
  conflictBlockerHighlight,
  dropTarget,
  tabletopMode = false,
  activePlayerColor,
  canInteract,
  onCell,
  onDie,
  onDiePointerDown,
  onDiePointerMove,
  onDiePointerUp,
  onDiePointerCancel
}: {
  game: GameState;
  conflictDice: Set<string>;
  conflictCells: Set<string>;
  recentMoveHighlights: Map<string, PlayerColor>;
  draggingDieId: string | null;
  botDraggingDieId: string | null;
  landingDieId: string | null;
  completionReward: BoardCompletionReward | null;
  conflictBlockerHighlight: ConflictBlockerHighlight | null;
  dropTarget: string | null;
  tabletopMode?: boolean;
  activePlayerColor?: string;
  canInteract: boolean;
  onCell: (row: number, col: number) => void;
  onDie: (die: Die) => void;
  onDiePointerDown: (event: ReactPointerEvent<HTMLElement>, die: Die) => void;
  onDiePointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  const completionSegments = completionReward?.activeKey
    ? completionSegmentsForKey(completionReward.activeKey, game)
    : [];
  const conflictBlockerSegments = conflictBlockerHighlight
    ? dieOutlineSegmentsForIds(game, conflictBlockerHighlight.dieIds)
    : [];
  const bonusLabel = completionReward?.bonusActions
    ? `+${completionReward.bonusActions} Action${completionReward.bonusActions === 1 ? "" : "s"}`
    : null;

  return (
    <section
      className={`board-wrap ${tabletopMode ? "is-tabletop-board" : ""} ${canInteract ? "" : "is-readonly"}`}
      style={{ "--active-player-color": activePlayerColor } as CSSProperties}
      aria-label="Disuko board"
    >
      <div className="board-grid" role="grid" aria-label="6 by 6 Disuko board">
        <svg className="board-grid-lines" viewBox="0 0 600 600" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <path className="board-grid-lines-thin" d="M100 0V600 M300 0V600 M500 0V600 M0 100H600 M0 200H600 M0 400H600 M0 500H600" vectorEffect="non-scaling-stroke" />
          <path className="board-grid-lines-thick" d="M200 0V600 M400 0V600 M0 300H600" vectorEffect="non-scaling-stroke" />
          <rect className="board-grid-lines-edge" width="600" height="600" vectorEffect="non-scaling-stroke" />
        </svg>
        {boardIndexes.map(({ row, col }) => {
          const die = getDieAt(game, row, col);
          const recentMoveColor = die ? recentMoveHighlights.get(die.id) : undefined;
          const moveLocked = Boolean(die && wasDieMovedThisTurn(game, die.id));
          const key = `${row}:${col}`;
          const cellClasses = [
            "board-cell",
            row === 0 || row === 3 ? "thick-top" : "",
            col === 0 || col === 2 || col === 4 ? "thick-left" : "",
            row === 5 ? "thick-bottom" : "",
            col === 5 ? "thick-right" : "",
            dropTarget === key ? "is-drop-target" : "",
            conflictCells.has(key) ? "has-conflict" : ""
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <button
              aria-label={`Row ${row + 1}, column ${col + 1}${die ? `, ${die.value}` : ""}`}
              className={cellClasses}
              data-col={col}
              data-row={row}
              key={key}
              role="gridcell"
              type="button"
              disabled={!canInteract}
              onClick={canInteract ? () => onCell(row, col) : undefined}
            >
              {die ? (
                <DieFace
                  die={die}
                  selected={game.selectedDieIds.includes(die.id)}
                  conflicted={conflictDice.has(die.id)}
                  recentMoveColor={recentMoveColor}
                  moveLocked={moveLocked}
                  landing={landingDieId === die.id}
                  draggingSource={draggingDieId === die.id || botDraggingDieId === die.id}
                  onClick={canInteract ? () => onDie(die) : undefined}
                  onPointerDown={canInteract ? (event) => onDiePointerDown(event, die) : undefined}
                  onPointerMove={canInteract ? onDiePointerMove : undefined}
                  onPointerUp={canInteract ? onDiePointerUp : undefined}
                  onPointerCancel={canInteract ? onDiePointerCancel : undefined}
                />
              ) : null}
            </button>
          );
        })}
        {completionSegments.map((segment, index) => (
          <div
            className={`completion-highlight-segment ${segment.outline === "die" ? "is-dice-outline" : ""}`}
            key={`${completionReward?.id}-${completionReward?.activeKey}-${index}`}
            style={completionSegmentStyle(
              segment,
              completionReward?.color ?? COMPLETION_FEEDBACK_COLOR,
              index
            )}
            aria-hidden="true"
          />
        ))}
        {conflictBlockerSegments.map((segment, index) => (
          <div
            className="completion-highlight-segment is-dice-outline is-conflict-blocker"
            key={`${conflictBlockerHighlight?.id}-${index}`}
            style={completionSegmentStyle(
              segment,
              conflictBlockerHighlight?.color ?? CONFLICT_BLOCKER_FEEDBACK_COLOR,
              index
            )}
            aria-hidden="true"
          />
        ))}
        {conflictBlockerHighlight ? (
          <div
            className={`completion-bonus-pop conflict-message-pop ${
              conflictBlockerHighlight.playerSlot ? `faces-${conflictBlockerHighlight.playerSlot}` : ""
            }`}
            key={`${conflictBlockerHighlight.id}-message`}
            style={{
              "--completion-color": conflictBlockerHighlight.messageColor,
              "--conflict-col": conflictBlockerHighlight.col,
              "--message-row": conflictBlockerHighlight.row === 0 ? 1 : conflictBlockerHighlight.row - 1
            } as CSSProperties}
            role="status"
            aria-live="polite"
          >
            Invalid move
          </div>
        ) : null}
        {completionReward?.bonusActions && bonusLabel ? (
          <div
            className={`completion-bonus-pop ${
              completionReward.playerSlot ? `faces-${completionReward.playerSlot}` : ""
            }`}
            key={`${completionReward.id}-bonus`}
            style={{ "--completion-color": completionReward.color } as CSSProperties}
            role="status"
            aria-live="polite"
          >
            {bonusLabel}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function OpeningRollTray({
  game,
  canResolve,
  onComplete
}: {
  game: GameState;
  canResolve: boolean;
  onComplete: () => void;
}): ReactElement {
  const [roundIndex, setRoundIndex] = useState(0);
  const [settled, setSettled] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const openingRoll = game.openingRoll;
  const rounds = openingRoll?.rounds ?? [];
  const safeRoundIndex = Math.min(roundIndex, Math.max(0, rounds.length - 1));
  const round = rounds[safeRoundIndex];
  const isFinalRound = safeRoundIndex === rounds.length - 1;
  const highRoll = round ? Math.max(...round.rolls.map(({ value }) => value)) : 0;
  const leaders = round?.rolls.filter(({ value }) => value === highRoll) ?? [];
  const winner = openingRoll
    ? game.players.find((player) => player.id === openingRoll.winnerPlayerId)
    : undefined;
  const playerIndexes = useMemo(() => {
    return round?.rolls.map(({ playerId }) => game.players.findIndex((player) => player.id === playerId)) ?? [];
  }, [game.players, round]);
  const dice = useMemo(() => {
    return (round?.rolls ?? []).map(({ playerId, value }, index) => {
      const playerIndex = game.players.findIndex((player) => player.id === playerId);
      const player = game.players[playerIndex];
      const initialValue = (((value + index + safeRoundIndex + 1) % 6) + 1) as DiceValue;
      return {
        id: `opening:${safeRoundIndex}:${playerId}`,
        initialValue,
        finalValue: value,
        playerColor: player?.color ?? "blue",
        playerIndex
      };
    });
  }, [game.players, round, safeRoundIndex]);

  useEffect(() => {
    setRoundIndex(0);
    setSettled(false);
  }, [game.seed]);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const board = document.querySelector<HTMLElement>(".board-wrap");

      if (!board) {
        setPosition(null);
        return;
      }

      const rect = board.getBoundingClientRect();
      setPosition({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [game.tabletopMode]);

  useEffect(() => {
    if (!settled || !round) {
      return;
    }

    let retryDelay = 2000;
    let timer: number;
    const finishRound = () => {
      if (!isFinalRound) {
        setRoundIndex((current) => current + 1);
        setSettled(false);
        return;
      }

      if (!canResolve) return;
      // A successful resolution leaves this screen. A lost or rejected write may leave the same opening on screen.
      timer = window.setTimeout(finishRound, retryDelay);
      retryDelay = Math.min(15000, retryDelay * 2);
      onCompleteRef.current();
    };
    timer = window.setTimeout(finishRound, animationMs(1050));

    return () => window.clearTimeout(timer);
  }, [canResolve, game.seed, isFinalRound, openingRoll?.winnerPlayerId, round, settled]);

  if (!openingRoll || !round) {
    return <></>;
  }

  const headline = settled
    ? isFinalRound
      ? `${winner?.name ?? "The winner"} rolls highest and goes first!`
      : `${leaders.map(({ playerId }) => game.players.find((player) => player.id === playerId)?.name ?? playerId).join(" and ")} tied — roll again!`
    : safeRoundIndex === 0
      ? "Roll for first turn"
      : "Tie-breaker roll";

  return createPortal(
    <section
      className={`opening-roll-tray ${settled ? "is-settled" : "is-rolling"}`}
      role="status"
      aria-live="polite"
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        width: position?.width,
        height: position?.height,
        visibility: position ? "visible" : "hidden"
      }}
    >
      <strong>{headline}</strong>
      <div className="opening-roll-stage">
        <Suspense fallback={<span className="opening-roll-loading">Preparing dice…</span>}>
          <RerollDice3D
            key={`${game.seed}:${safeRoundIndex}`}
            dice={dice}
            playerColor="blue"
            variant={rerollVariantFromKey(`${game.seed}:opening:${safeRoundIndex}`)}
            openingPlayerIndexes={playerIndexes}
            onSettled={() => setSettled(true)}
          />
        </Suspense>
      </div>
      <div className="opening-roll-results" aria-label={`Opening roll round ${safeRoundIndex + 1}`}>
        {round.rolls.map(({ playerId, value }) => {
          const player = game.players.find((candidate) => candidate.id === playerId);
          return (
            <span
              className={settled && value === highRoll ? "is-high-roll" : ""}
              key={playerId}
              style={{ "--opening-player-color": playerColorCssVars[player?.color ?? "blue"] } as CSSProperties}
            >
              <b>{player?.name ?? playerId}</b>
              <em>{settled ? value : "–"}</em>
            </span>
          );
        })}
      </div>
      {settled && isFinalRound && !canResolve ? (
        <small>Waiting for the first player’s game to sync…</small>
      ) : null}
    </section>,
    document.body
  );
}
function FloatingRerollTray({
  onSettled,
  playerId,
  playerName,
  dice,
  finalDice,
  phase,
  playerColor,
  variant,
  launchSide,
  tabletopSlot,
  canEdit,
  onDieClick,
  onDiePointerDown,
  onDiePointerMove,
  onDiePointerUp,
  onDiePointerCancel
}: {
  playerId: string;
  playerName: string;
  dice: Die[];
  finalDice?: Die[];
  phase?: RerollAnimationPhase;
  onSettled: () => void;
  playerColor: PlayerColor;
  variant: number;
  launchSide: "top" | "right" | "bottom" | "left";
  tabletopSlot?: TabletopSlot;
  canEdit: boolean;
  onDieClick: (die: Die) => void;
  onDiePointerDown: (event: ReactPointerEvent<HTMLElement>, die: Die) => void;
  onDiePointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  const trayRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    returnX: number;
    returnY: number;
    returnByDieId: Record<string, ScreenPoint>;
    startByDieId: Record<string, ScreenPoint>;
  } | null>(null);
  const [landedCentersByDieId, setLandedCentersByDieId] = useState<Record<string, ScreenPoint>>({});
  const [returnLayoutReady, setReturnLayoutReady] = useState(false);

  useLayoutEffect(() => {
    if (phase !== "returning") {
      setReturnLayoutReady(false);
    }
  }, [phase]);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const tray = trayRef.current;
      const anchors = Array.from(document.querySelectorAll<HTMLElement>("[data-reroll-anchor-player-id]"));
      const source = anchors.find(
        (anchor) =>
          anchor.dataset.rerollAnchorPlayerId === playerId &&
          anchor.getBoundingClientRect().width > 0 &&
          anchor.getBoundingClientRect().height > 0
      );
      const board = document.querySelector<HTMLElement>(".board-wrap");

      if (!tray || !source || !board) {
        setPosition(null);
        return;
      }

      const sourceRect = source.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      const boardCenter = {
        x: boardRect.left + boardRect.width / 2,
        y: boardRect.top + boardRect.height / 2
      };
      const cssPosition = tabletopSlot === "top"
        ? { left: boardRect.right, top: boardRect.bottom }
        : tabletopSlot === "left"
          ? { left: boardRect.right, top: boardRect.top }
          : tabletopSlot === "right"
            ? { left: boardRect.left, top: boardRect.bottom }
            : { left: boardRect.left, top: boardRect.top };
      const sourceCenter = {
        x: sourceRect.left + sourceRect.width / 2,
        y: sourceRect.top + sourceRect.height / 2
      };
      const toLocalReturn = (screenReturn: ScreenPoint): ScreenPoint => tabletopSlot === "top"
        ? { x: -screenReturn.x, y: -screenReturn.y }
        : tabletopSlot === "left"
          ? { x: screenReturn.y, y: -screenReturn.x }
          : tabletopSlot === "right"
            ? { x: -screenReturn.y, y: screenReturn.x }
            : screenReturn;
      const localReturn = toLocalReturn({
        x: sourceCenter.x - boardCenter.x,
        y: sourceCenter.y - boardCenter.y
      });
      const rerollDieElements = Array.from(tray.querySelectorAll<HTMLElement>("[data-reroll-die-id]"));
      const returnByDieId = Object.fromEntries(
        dice.map((die) => {
          const dieElement = rerollDieElements.find((element) => element.dataset.rerollDieId === die.id);
          const valueSlot = source.querySelector<HTMLElement>('[data-dice-value-slot="' + die.value + '"]');

          if (!dieElement || !valueSlot) {
            return [die.id, localReturn];
          }

          const dieRect = dieElement.getBoundingClientRect();
          const valueSlotRect = valueSlot.getBoundingClientRect();
          return [
            die.id,
            toLocalReturn({
              x: valueSlotRect.left + valueSlotRect.width / 2 - (dieRect.left + dieRect.width / 2),
              y: valueSlotRect.top + valueSlotRect.height / 2 - (dieRect.top + dieRect.height / 2)
            })
          ];
        })
      );

      const startByDieId = Object.fromEntries(
        dice.map((die) => {
          const dieElement = rerollDieElements.find((element) => element.dataset.rerollDieId === die.id);
          const landedCenter = landedCentersByDieId[die.id];

          if (!dieElement || !landedCenter) {
            return [die.id, { x: 0, y: 0 }];
          }

          const dieRect = dieElement.getBoundingClientRect();
          return [
            die.id,
            toLocalReturn({
              x: landedCenter.x - (dieRect.left + dieRect.width / 2),
              y: landedCenter.y - (dieRect.top + dieRect.height / 2)
            })
          ];
        })
      );
      setPosition({
        left: cssPosition.left,
        top: cssPosition.top,
        width: boardRect.width,
        height: boardRect.height,
        returnX: localReturn.x,
        returnY: localReturn.y,
        returnByDieId,
        startByDieId
      });
      if (phase === "returning") {
        setReturnLayoutReady(true);
      }
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [dice.length, landedCentersByDieId, phase, playerId, tabletopSlot, position?.height, position?.width]);

  const threeDDice = useMemo(() => {
    const finalDiceById = new Map((finalDice ?? dice).map((die) => [die.id, die]));
    return dice.map((die) => {
      const finalDie = finalDiceById.get(die.id) ?? die;
      return { id: die.id, initialValue: die.value, finalValue: finalDie.value };
    });
  }, [dice, finalDice]);
  const showThreeDRoll = phase === "gathering" || phase === "rolling" || phase === "landed";
  const renderedPhase = phase === "returning" && !returnLayoutReady ? "return-preparing" : phase;

  return createPortal(
    <div
      className={`floating-reroll-tray ${renderedPhase ? `is-${renderedPhase}` : "is-selecting"} ${
        !phase && dice.length === 0 ? "is-empty" : ""
      } ${
        tabletopSlot ? `is-tabletop tabletop-facing-${tabletopSlot}` : ""
      }`}
      ref={trayRef}
      role="group"
      aria-label={`${playerName} reroll tray`}
      style={
        {
          left: position?.left ?? 0,
          top: position?.top ?? 0,
          width: position?.width,
          height: position?.height,
          visibility: position ? "visible" : "hidden",
          "--reroll-return-x": `${position?.returnX ?? 0}px`,
          "--reroll-return-y": `${position?.returnY ?? 0}px`
        } as CSSProperties
      }
    >
      <strong>
        {phase ? `${playerName} is re-rolling` : "Select or drop dice here to re-roll"}
      </strong>
      <div className={"reroll-tray-dice" + (showThreeDRoll ? " has-3d-roll" : "")}>
        {showThreeDRoll ? (
          <Suspense
            fallback={(
              <div className="reroll-3d-suspense-dice" aria-hidden="true">
                {dice.map((die) => <DieFace die={die} compact key={die.id} />)}
              </div>
            )}
          >
            <RerollDice3D
              dice={threeDDice}
              playerColor={playerColor}
              variant={variant}
              launchSide={launchSide}
              onSettledCenters={setLandedCentersByDieId}
              onSettled={onSettled}
            />
          </Suspense>
        ) : dice.map((die, index) => (
            <button
              className="reroll-tray-die"
              data-reroll-die-id={die.id}
              type="button"
              key={die.id}
              disabled={!canEdit}
              aria-label={canEdit ? `Return ${die.value} to the dice tray` : `Rolling ${die.value}`}
              style={
                {
                  "--reroll-die-index": index,
                  "--reroll-die-start-x": `${position?.startByDieId[die.id]?.x ?? 0}px`,
                  "--reroll-die-start-y": `${position?.startByDieId[die.id]?.y ?? 0}px`,
                  "--reroll-die-return-x": `${position?.returnByDieId[die.id]?.x ?? position?.returnX ?? 0}px`,
                  "--reroll-die-return-y": `${position?.returnByDieId[die.id]?.y ?? position?.returnY ?? 0}px`
                } as CSSProperties
              }
              onClick={canEdit ? () => onDieClick(die) : undefined}
              onPointerDown={canEdit ? (event) => onDiePointerDown(event, die) : undefined}
              onPointerMove={canEdit ? onDiePointerMove : undefined}
              onPointerUp={canEdit ? onDiePointerUp : undefined}
              onPointerCancel={canEdit ? onDiePointerCancel : undefined}
            >
              <DieFace die={die} compact />
            </button>
          ))}
      </div>
    </div>,
    document.body
  );
}

function DiceTray({
  groups,
  opponentRerollTargets,
  selectedIds,
  player,
  mode,
  draggingDieId,
  openRerollValue,
  actionCountLabel,
  rollLabel,
  rollColor,
  rollActive,
  rollDisabled = false,
  disabled = false,
  hidePlayerName = false,
  showPlayerName = false,
  className,
  style,
  onGroup,
  showActionControls = true,
  onRoll,
  onCancelReroll,
  onSetRerollCount,
  onRerollStackPointerDown,
  onRerollStackPointerMove,
  onRerollStackPointerUp,
  onRerollStackPointerCancel,
  onDiePointerDown,
  onDiePointerMove,
  onDiePointerUp,
  onDiePointerCancel
}: {
  groups: DiceValueGroup[];
  opponentRerollTargets?: ReadonlySet<string>;
  selectedIds: Set<string>;
  player: Player;
  mode: ActionMode;
  draggingDieId: string | null;
  openRerollValue: DiceValue | null;
  actionCountLabel: string;
  rollLabel: string;
  rollColor: "blue" | "green";
  rollActive: boolean;
  rollDisabled?: boolean;
  disabled?: boolean;
  hidePlayerName?: boolean;
  showPlayerName?: boolean;
  className?: string;
  style?: CSSProperties;
  onGroup: (group: DiceValueGroup) => void;
  showActionControls?: boolean;
  onRoll: () => void;
  onCancelReroll: () => void;
  onSetRerollCount: (group: DiceValueGroup, count: number) => void;
  onRerollStackPointerDown: (event: ReactPointerEvent<HTMLElement>, group: DiceValueGroup) => void;
  onRerollStackPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onRerollStackPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onRerollStackPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerDown: (event: ReactPointerEvent<HTMLElement>, die: Die) => void;
  onDiePointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  return (
    <section
      className={`dice-tray ${disabled ? "is-disabled" : ""} ${className ?? ""}`}
      data-player-id={player.id}
      data-reroll-anchor-player-id={player.id}
      style={style}
      aria-label={hidePlayerName ? `${player.color} dice tray` : `${player.name}'s dice tray`}
    >
      <div className="tray-control-row">
        <div className="tray-dice-column">
          <div
            className={`tray-status-row ${showPlayerName ? "has-player-name" : ""}`}
            aria-live="polite"
          >
            {showPlayerName ? (
              <span className={player.controller?.kind === "bot" ? "tray-player-name player-name-stack is-bot" : "tray-player-name"}>
                {player.controller?.kind === "bot" ? (
                  <span className="bot-difficulty-label">{botDifficultyLabel(player.controller.difficulty)}</span>
                ) : null}
                <span>{player.name}</span>
              </span>
            ) : null}
            <span className="tray-action-counter">{actionCountLabel}</span>
          </div>
          <DiceRail
            groups={groups}
            opponentRerollTargets={opponentRerollTargets}
            selectedIds={selectedIds}
            draggingDieId={draggingDieId}
            emptyLabel={mode === "reroll" ? "All dice are in the re-roll tray." : "All dice are on the board."}
            rerollMode={false}
            openRerollValue={openRerollValue}
            disabled={disabled}
            onGroup={onGroup}
            onSetRerollCount={onSetRerollCount}
            onRerollStackPointerDown={onRerollStackPointerDown}
            onRerollStackPointerMove={onRerollStackPointerMove}
            onRerollStackPointerUp={onRerollStackPointerUp}
            onRerollStackPointerCancel={onRerollStackPointerCancel}
            onDiePointerDown={onDiePointerDown}
            onDiePointerMove={onDiePointerMove}
            onDiePointerUp={onDiePointerUp}
            onDiePointerCancel={onDiePointerCancel}
          />
        </div>
        {showActionControls ? (
          <div className="tray-action-column">
            {mode === "reroll" && !disabled ? (
              <button className="reroll-cancel-button" type="button" onClick={onCancelReroll}>
                Cancel
              </button>
            ) : null}
            <ActionButton
              color={rollColor}
              icon={<MiniDieIcon />}
              label={rollLabel}
              active={rollActive}
              disabled={disabled || rollDisabled}
              className="tray-roll-button"
              onClick={onRoll}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

function DiceRail({
  groups,
  opponentRerollTargets,
  selectedIds,
  draggingDieId,
  emptyLabel,
  className,
  readOnly = false,
  disabled = false,
  rerollMode = false,
  openRerollValue = null,
  onGroup,
  onSetRerollCount,
  onRerollStackPointerDown,
  onRerollStackPointerMove,
  onRerollStackPointerUp,
  onRerollStackPointerCancel,
  onDiePointerDown,
  onDiePointerMove,
  onDiePointerUp,
  onDiePointerCancel
}: {
  groups: DiceValueGroup[];
  opponentRerollTargets?: ReadonlySet<string>;
  selectedIds?: Set<string>;
  draggingDieId?: string | null;
  emptyLabel: string;
  className?: string;
  readOnly?: boolean;
  disabled?: boolean;
  rerollMode?: boolean;
  openRerollValue?: DiceValue | null;
  onGroup?: (group: DiceValueGroup) => void;
  onSetRerollCount?: (group: DiceValueGroup, count: number) => void;
  onRerollStackPointerDown?: (event: ReactPointerEvent<HTMLElement>, group: DiceValueGroup) => void;
  onRerollStackPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onRerollStackPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onRerollStackPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerDown?: (event: ReactPointerEvent<HTMLElement>, die: Die) => void;
  onDiePointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDiePointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  const activeRerollButton = useRef<HTMLButtonElement | null>(null);
  const [pickerPosition, setPickerPosition] = useState<{ left: number; top: number } | null>(null);
  const visibleGroups = groups
    .map((group) => {
      const visibleDice = draggingDieId ? group.dice.filter((die) => die.id !== draggingDieId) : group.dice;

      return {
        group,
        dice: visibleDice,
        representativeDie: visibleDice[0]
      };
    })
    .filter((group) => Boolean(group.representativeDie));
  const visibleGroupByValue = new Map(visibleGroups.map((group) => [group.group.value, group]));
  const openGroup =
    rerollMode && openRerollValue !== null
      ? groups.find((group) => group.value === openRerollValue && group.count > 1)
      : undefined;
  const openSelectedCount = openGroup ? openGroup.dice.filter((die) => selectedIds?.has(die.id)).length : 0;

  useLayoutEffect(() => {
    if (!rerollMode || openRerollValue === null || !activeRerollButton.current) {
      setPickerPosition(null);
      return;
    }

    const updatePickerPosition = () => {
      const rect = activeRerollButton.current?.getBoundingClientRect();

      if (!rect) {
        setPickerPosition(null);
        return;
      }

      const pickerHalfWidth = 58;
      const centeredLeft = rect.left + rect.width / 2;

      setPickerPosition({
        left: Math.min(Math.max(centeredLeft, pickerHalfWidth), window.innerWidth - pickerHalfWidth),
        top: Math.max(0, rect.top - 6)
      });
    };

    updatePickerPosition();
    window.addEventListener("resize", updatePickerPosition);
    window.addEventListener("scroll", updatePickerPosition, true);

    return () => {
      window.removeEventListener("resize", updatePickerPosition);
      window.removeEventListener("scroll", updatePickerPosition, true);
    };
  }, [openRerollValue, rerollMode, openSelectedCount, visibleGroups.length]);

  return (
    <div
      className={`dice-rail-groove ${readOnly ? "is-readonly" : ""} ${className ?? ""}`}
      role="group"
      aria-label={visibleGroups.length === 0 ? emptyLabel : undefined}
      style={
        {
          "--rail-group-count": DICE_VALUES.length,
          "--rail-gap-count": DICE_VALUES.length - 1
        } as CSSProperties
      }
    >
      {DICE_VALUES.map((value) => {
        const visibleGroup = visibleGroupByValue.get(value);

        if (!visibleGroup) {
          return (
            <span className="rail-value-slot is-empty-value" data-dice-value-slot={value} key={value}>
              <span className="rail-die is-readonly" aria-hidden="true">
                <DieFace die={placeholderDice[value]} compact placeholder />
              </span>
            </span>
          );
        }

        const { group, dice, representativeDie } = visibleGroup;
        const selectedCount = group.dice.filter((die) => selectedIds?.has(die.id)).length;
        const selected = selectedCount > 0;
        const displayCount = rerollMode ? group.count : dice.length;
        const multiplier = displayCount > 1 ? displayCount : undefined;
        const eligibleOpponentDie = opponentRerollTargets && dice.find((die) => opponentRerollTargets.has(die.id));

        if (readOnly || (opponentRerollTargets && !eligibleOpponentDie) || !onGroup || !onDiePointerDown || !onDiePointerMove || !onDiePointerUp || !onDiePointerCancel) {
          return (
            <span className="rail-value-slot" data-dice-value-slot={value} key={value}>
              <span className="rail-die is-readonly">
                <DieFace die={representativeDie} selected={selected} compact multiplier={multiplier} />
              </span>
            </span>
          );
        }

        const pickerOpen = rerollMode && group.count > 1 && openRerollValue === group.value && onSetRerollCount;

        return (
          <span className={`rail-value-slot${eligibleOpponentDie ? " is-opponent-reroll-target" : ""}`} data-dice-value-slot={value} key={value}>
            <span className={`rail-stack ${pickerOpen ? "has-picker" : ""}`}>
              <button
                aria-label={
                  eligibleOpponentDie ? `Select opponent die showing ${value} to re-roll` : rerollMode
                    ? `${group.value}, ${selectedCount} of ${group.count} selected to reroll`
                    : `${group.value}`
                }
                className={`rail-die ${selected ? "is-selected" : ""}`}
                ref={pickerOpen ? activeRerollButton : undefined}
                type="button"
                disabled={disabled}
                onClick={disabled ? undefined : () => onGroup(group)}
                onPointerDown={(event) =>
                  disabled
                    ? undefined
                    : rerollMode && onRerollStackPointerDown
                      ? onRerollStackPointerDown(event, group)
                      : onDiePointerDown(event, eligibleOpponentDie ?? representativeDie)
                }
                onPointerMove={
                  disabled ? undefined : rerollMode && onRerollStackPointerMove ? onRerollStackPointerMove : onDiePointerMove
                }
                onPointerUp={
                  disabled ? undefined : rerollMode && onRerollStackPointerUp ? onRerollStackPointerUp : onDiePointerUp
                }
                onPointerCancel={
                  disabled
                    ? undefined
                    : rerollMode && onRerollStackPointerCancel
                      ? onRerollStackPointerCancel
                      : onDiePointerCancel
                }
                onPointerLeave={
                  disabled ? undefined : rerollMode && onRerollStackPointerCancel ? onRerollStackPointerCancel : undefined
                }
              >
                <DieFace die={eligibleOpponentDie ?? representativeDie} selected={selected} compact multiplier={multiplier} />
              </button>
            </span>
          </span>
        );
      })}
      {openGroup && onSetRerollCount && pickerPosition
        ? createPortal(
            <StackRerollPicker
              group={openGroup}
              selectedCount={openSelectedCount}
              style={{
                left: pickerPosition.left,
                top: pickerPosition.top
              }}
              onSetCount={onSetRerollCount}
            />,
            document.body
          )
        : null}
    </div>
  );
}

function StackRerollPicker({
  group,
  selectedCount,
  style,
  onSetCount
}: {
  group: DiceValueGroup;
  selectedCount: number;
  style?: CSSProperties;
  onSetCount: (group: DiceValueGroup, count: number) => void;
}): ReactElement {
  return (
    <div
      className="stack-reroll-picker"
      role="group"
      aria-label={`Choose how many ${group.value}s to reroll`}
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <button type="button" aria-label="Select fewer dice" onClick={() => onSetCount(group, selectedCount - 1)}>
        -
      </button>
      <strong>
        {selectedCount}/{group.count}
      </strong>
      <button type="button" aria-label="Select more dice" onClick={() => onSetCount(group, selectedCount + 1)}>
        +
      </button>
    </div>
  );
}

function MenuOverlay({
  game,
  section = "local",
  onResume,
  onNewGame,
  newGameLabel = "New game"
}: {
  game: GameState;
  section?: "local" | "online";
  onResume: () => void;
  onNewGame: () => void;
  newGameLabel?: string;
}): ReactElement {
  return (
    <div className="menu-backdrop menu-page" data-menu-section={section} role="dialog" aria-modal="true" aria-labelledby="menu-title">
      <section className="menu-panel setup-panel">
        <div className="online-heading">
          <img className="setup-logo" src={logoUrl} alt="Disuko" />
        </div>
        <h2 id="menu-title">Game menu</h2>
        <dl className="menu-stats">
          <div><dt>Turn</dt><dd>{game.turnNumber}</dd></div>
          <div><dt>Players</dt><dd>{game.players.length}</dd></div>
          <div><dt>Sets</dt><dd>{game.completedKeys.length}</dd></div>
        </dl>
        <section className="online-card" aria-label="Preferences">
          <SoundToggle />
          <AnimationSpeedControl />
        </section>
        <details className="setup-rules">
          <summary>How to play</summary>
          <p>
            Fill rows, columns, the six 2×3 boxes, and value sets to earn extra actions. Duplicates
            remain until challenged.
          </p>
        </details>
        <div className="setup-actions">
          <button className="secondary-button" data-tone="red" type="button" onClick={onNewGame}>
            {newGameLabel}
          </button>
          <button className="primary-button" data-tone="green" type="button" onClick={onResume}>
            Resume
          </button>
        </div>
      </section>
    </div>
  );
}

function ActionButton({
  color,
  icon,
  label,
  active,
  disabled = false,
  className,
  onClick
}: {
  color: "blue" | "green" | "gold" | "red";
  icon?: ReactNode;
  label: string;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      className={`action-button action-${color} ${active ? "is-active" : ""} ${className ?? ""}`}
      aria-label={label}
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      {icon ? (
        <span className="action-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className={icon ? "action-label" : undefined}>{label}</span>
    </button>
  );
}

function DieFace({
  die,
  selected = false,
  conflicted = false,
  recentMoveColor,
  moveLocked = false,
  landing = false,
  draggingSource = false,
  compact = false,
  placeholder = false,
  multiplier,
  onClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel
}: {
  die: Die;
  selected?: boolean;
  conflicted?: boolean;
  recentMoveColor?: PlayerColor;
  moveLocked?: boolean;
  landing?: boolean;
  draggingSource?: boolean;
  compact?: boolean;
  placeholder?: boolean;
  multiplier?: number | string;
  onClick?: () => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel?: (event: ReactPointerEvent<HTMLElement>) => void;
}): ReactElement {
  return (
    <span
      aria-hidden={placeholder || undefined}
      aria-label={placeholder ? undefined : `${die.value}`}
      className={`die-face die-${die.ownerId} ${placeholder ? "is-placeholder" : ""} ${selected ? "is-selected" : ""} ${
        conflicted ? "is-conflicted" : ""
      } ${recentMoveColor ? `is-recent-move recent-${recentMoveColor}` : ""} ${
        draggingSource ? "is-dragging-source" : ""
      } ${landing ? "is-landing" : ""} ${compact ? "is-compact" : ""}`}
      data-die-id={placeholder ? undefined : die.id}
      data-live-die-3d={placeholder ? undefined : "true"}
      data-live-die-value={placeholder ? undefined : die.value}
      data-live-die-owner={placeholder ? undefined : die.ownerId}
      onClick={(event) => {
        if (!onClick) {
          return;
        }

        event.stopPropagation();
        onClick();
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      role={placeholder ? undefined : onClick ? "button" : "img"}
      tabIndex={onClick ? 0 : undefined}
    >
      <span className="die-face-depth" aria-hidden="true" />
      <span className="die-face-surface" aria-hidden="true">
        {pipMap[die.value].map((position) => (
          <span
            className="pip"
            key={position}
            style={{
              gridColumn: pipPositions[position].col,
              gridRow: pipPositions[position].row
            }}
          />
        ))}
      </span>

      {multiplier ? <span className="die-multiplier">{multiplier}</span> : null}
      {moveLocked ? (
        <span className="die-lock-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" focusable="false">
            <path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10" />
            <rect x="5" y="9" width="14" height="11" rx="2.25" />
            <circle cx="12" cy="14" r="1.25" />
            <path className="die-lock-keyway" d="M12 15.25v2" />
          </svg>
        </span>
      ) : null}
    </span>
  );
}

function MiniDieIcon(): ReactElement {
  return (
    <span className="mini-die">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

function loadSavedGame(): GameState | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved ? restoreGame(saved) : null;
  } catch {
    return null;
  }
}
