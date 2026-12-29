import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { useGame } from '@/context/GameContext';
import { useAuth } from '@/context/AuthContext';
import { GameMap, type DeathMarker } from '@/components/GameMap';
import { NotificationFeed } from '@/components/NotificationFeed';
import { Modal } from '@/components/Modal';
import { EntryEditor } from '@/components/EntryEditor';
import { useElapsed, useRemaining, formatDuration } from '@/hooks/useElapsed';
import { useNow } from '@/hooks/useNow';
import { friendlyError } from '@/services/errorUtils';
import { stalenessLevel, stalenessColor, formatAgo, STALE_MS, unaccountedPlayers, unaccountedReasonText, isLowBattery, formatBattery } from '@/services/locationStatus';
import {
  openLobby, reopenSetup, startGame, endGame, startCleanup, reopenPlay, startEndgame, ENDGAME_RALLY_ID, updateGameConfig, gameConfig,
  addCheckpoint, updateCheckpoint, deleteCheckpoint,
  updateMemberRole, removePlayer, eliminatePlayer, revivePlayer, clearSos, ackSos, sendBroadcast,
  deleteGame, setGameArchived, reviewRation, rationInterval, setMemberDistrict, setSpectator,
  revealCheckpointNow, setRevealSchedule, parseEventDate, formatEventDate,
  sendGmMessage, subscribeGmMessages, deleteScheduledEvent,
  uploadArenaOverlay, setMapOverlay, setGameMedia, resetPracticeGame, importCheckpoints,
} from '@/services/gameService';
import { parseGpxWaypoints, expandBoundary, type GpxParseResult } from '@/services/gpxImport';
import { checkpointsToCsv } from '@/services/checkpointCsv';
import { downloadCsv } from '@/services/csv';
import { CheckpointImportModal } from '@/components/CheckpointImportModal';
import { DistrictsModal } from '@/components/DistrictsModal';
import { RedemptionsModal } from '@/components/RedemptionsModal';
import { RulebookModal } from '@/components/RulebookModal';
import { SummaryModal } from '@/components/SummaryModal';
import { ItemsModal } from '@/components/ItemsModal';
import { checkCard } from '@/services/itemsCsv';
import { normalizeYoutubeUrl, normalizePhotosUrl } from '@shared/common/mediaLinks';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, Collections } from '@/services/firebase';
import {
  KIND_META, TRIGGER_META, checkpointKind, VIS_META, VIS_ORDER,
  behaviorSummary, CHECKPOINT_ICON_EMOJIS, DEFAULT_CHECKPOINT_ICON, checkpointIconEmoji,
} from '@/services/checkpointKinds';
import { validateGameConfig, requireMinInt } from '@shared/common/gameConfigValidation';
import { startGamePreflight } from '@shared/common/startPreflight';
import { isInertEntry } from '@shared/common/runbook';
import { isJoinCode, joinDeepLink } from '@shared/common/joinCode';
import { pointInBoundary } from '@shared/common/geo';
import { deleteField } from 'firebase/firestore';
import type {
  Arrival, Checkpoint, RunbookEntry, GameMember, MapBoundary, PlayerLocation, RationSubmission,
  CheckpointVisibility, RevealTrigger, RevealAudience, CheckpointReveal, FsTimestamp, Broadcast, EntryTrip, Game,
  GameItem, Obligation,
  GameSecrets,
} from '@shared/types';

const PHASE_LABEL: Record<string, string> = {
  setup: 'SETUP', lobby: 'LOBBY', play: 'IN PLAY', endgame: 'END-GAME', results: 'RESULTS',
};

/** #42: the 4 overlay corners (TL,TR,BR,BL) seeded from a boundary's bounding box. */
function boundaryQuad(b: MapBoundary): { latitude: number; longitude: number }[] {
  return [
    { latitude: b.maxLat, longitude: b.minLng }, // TL
    { latitude: b.maxLat, longitude: b.maxLng }, // TR
    { latitude: b.minLat, longitude: b.maxLng }, // BR
    { latitude: b.minLat, longitude: b.minLng }, // BL
  ];
}

export function GameScreen() {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();
  const { game, phase, checkpoints, runbookEntries, members, playerLocations, arrivals, rations, items, obligations, redemptions, entryTrips, markers, loadGame, clearGame } = useGame();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [showCodes, setShowCodes] = useState(false);
  const [secrets, setSecrets] = useState<GameSecrets | null>(null);
  const [showPlayers, setShowPlayers] = useState(false);
  const [showBroadcast, setShowBroadcast] = useState(false);
  const [showGmMessages, setShowGmMessages] = useState(false); // co-GM messaging (#40)
  const [showConfig, setShowConfig] = useState(false);
  const [showRations, setShowRations] = useState(false);
  const [showRedemptions, setShowRedemptions] = useState(false); // #106
  const [showSummary, setShowSummary] = useState(false); // #112
  // #41 end-game: tap-to-place rally flow + the live rally point (from the marker doc).
  const [placingRally, setPlacingRally] = useState(false);
  const [rallyDraft, setRallyDraft] = useState<{ latitude: number; longitude: number } | null>(null);
  const [rally, setRally] = useState<{ latitude: number; longitude: number } | null>(null);
  // Post-game map: a finished game keeps its arena (boundary, checkpoints, where players
  // died), so the GM can walk back over it in `results` instead of being locked to the recap.
  const [resultsMap, setResultsMap] = useState(false);
  const elapsed = useElapsed(game?.startedAt, game?.endedAt);
  const remaining = useRemaining(game?.startedAt, gameConfig(game).durationMinutes, game?.endedAt);
  const now = useNow(10000);

  useEffect(() => {
    if (gameId) loadGame(gameId, 'gm');
    return () => clearGame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  // The GM and crew codes live apart from the game doc, which every player can read.
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(
      doc(db, Collections.GAME_SECRETS, gameId),
      (snap) => setSecrets((snap.data() as GameSecrets | undefined) ?? null),
      (err) => console.error('[GameScreen] join codes listener error', err)
    );
  }, [gameId]);

  // #41: track the live end-game rally point so the map shows it (survives reload).
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(
      doc(db, Collections.GAMES, gameId, Collections.MARKERS, ENDGAME_RALLY_ID),
      (snap) => {
        const d = snap.data();
        setRally(
          d && typeof d.latitude === 'number' && typeof d.longitude === 'number'
            ? { latitude: d.latitude, longitude: d.longitude }
            : null
        );
      },
      (err) => console.error('[GameScreen] rally listener error', err)
    );
  }, [gameId]);

  function beginEndgame() {
    if (!gameId || !rallyDraft) return;
    if (!window.confirm(
      'Begin the final showdown? Rations turn off and every player is rallied to the point you placed. Tracking, alerts, and checkpoints keep running. You can still End Game.'
    )) return;
    run(async () => {
      await startEndgame(gameId, rallyDraft);
      setPlacingRally(false);
      setRallyDraft(null);
    });
  }

  async function run(fn: () => Promise<void>) {
    if (!gameId) return;
    setBusy(true);
    try { await fn(); }
    catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  // #90: from inside a game, deleting a *finished* one is a soft delete with a 20-minute
  // undo. The undo affordance itself lives on My Games (this screen is about to navigate
  // away), so this only has to be honest about what's happening — including that other
  // members lose their history, which is the part a GM doesn't otherwise think about.
  function confirmDelete() {
    const finished = phase === 'results';
    if (
      !window.confirm(
        finished
          ? `Delete "${game?.name ?? 'this game'}"?\n\nThis removes the game for EVERYONE — every player who took part loses their record of it, not just you. You have 20 minutes to undo it from My Games, then it is gone for good.`
          : `Delete "${game?.name ?? 'this game'}"? This permanently removes the game, its checkpoints, and all members. This cannot be undone.`
      )
    ) {
      return;
    }
    run(async () => {
      await deleteGame(gameId!);
      navigate('/games');
    });
  }

  function archiveAndExit() {
    if (!user) return;
    run(async () => {
      await setGameArchived(gameId!, user.uid, true);
      navigate('/games');
    });
  }

  const players = members.filter((m) => m.role === 'player');

  // Stale-fix tracking: Outdoor GM is the only tracker now (replaces Pingo), so a
  // silent drop-off must be visible. userId → last fix (ms).
  const lastFixByUser = new Map<string, number>();
  // userId → last reported battery level (0–1), for the low-battery flag (#35).
  const batteryByUser = new Map<string, number>();
  for (const loc of playerLocations) {
    const ms = loc.updatedAt?.toMillis?.();
    if (ms) lastFixByUser.set(loc.userId, ms);
    if (typeof loc.battery === 'number') batteryByUser.set(loc.userId, loc.battery);
  }
  const notReporting = players.filter((p) => {
    if (p.out) return false;
    const ms = lastFixByUser.get(p.userId);
    return ms == null || now - ms >= STALE_MS;
  }).length;
  const aliveCount = players.filter((p) => !p.out).length;

  // #94/#99: dead players keep uploading now, so the map has to decide what to draw.
  // Normally they are hidden — a dozen pins for people no longer playing just make the
  // living harder to pick out. The two exceptions are an **open safety alert** (which is
  // precisely the case the lifted tracking gate exists for — withholding that pin would
  // defeat #94) and **`cleanup`** (#84), whose entire job is finding people and props.
  // #84: recovery progress. Every checkpoint is projected into `markers` when cleanup
  // opens, so the marker set IS the drop list and `clearedAt` is the tally — no extra
  // field and no second collection. The phase only ever ends manually; this is the cue that
  // tells the GM it is safe to.
  const dropMarkers = markers.filter((m) => m.checkpointId !== ENDGAME_RALLY_ID);
  const dropTotal = dropMarkers.length;
  const dropsCleared = dropMarkers.filter((m) => m.clearedAt).length;
  const allDropsCleared = dropTotal > 0 && dropsCleared === dropTotal;

  const sosUserIds = new Set(members.filter((m) => m.sos).map((m) => m.userId));
  const hiddenOnMap = new Set(members.filter((m) => m.out && !m.sos).map((m) => m.userId));
  const drawnLocations =
    phase === 'cleanup' ? playerLocations : playerLocations.filter((l) => !hiddenOnMap.has(l.userId));

  const deathMarkers: DeathMarker[] = members
    .filter((m) => m.out && m.deathLocation)
    .map((m) => ({
      userId: m.userId,
      displayName: m.displayName,
      latitude: m.deathLocation!.latitude,
      longitude: m.deathLocation!.longitude,
    }));

  async function broadcast(message: string, targetPlayerId?: string) {
    await run(() => sendBroadcast(gameId!, message, targetPlayerId));
  }

  // Full Start-Game preflight (#23): hard-block the four preconditions that make a game
  // unplayable, then keep the #16 unlocated-players advisory as a confirm-past warning.
  function confirmStart() {
    const located = players.filter((p) => lastFixByUser.has(p.userId)).length;
    const { blockers, warnings } = startGamePreflight({
      hasBoundary: !!game?.boundary,
      checkpointCount: checkpoints.length,
      checkpoints, // 2026-09-06: powers the too-close-checkpoints advisory
      playerCount: players.length,
      // The web GM dashboard is itself a live alert surface (the GM watching sees arrivals
      // in real time), so a GM FCM push token isn't required to start from web.
      gmHasToken: true,
      inertEntries: runbookEntries.filter(isInertEntry),
      unlocatedPlayerCount: players.length - located,
    });
    if (blockers.length > 0) {
      window.alert(`Can’t start yet. Resolve these first:\n\n${blockers.map((b) => `• ${b}`).join('\n')}`);
      return;
    }
    if (warnings.length > 0 && !window.confirm(`${warnings.join('\n\n')}\n\nStart anyway?`)) return;
    run(() => startGame(gameId!));
  }

  const rationsEnabled = gameConfig(game).rationsEnabled;
  const pendingRations = rations.filter((r) => r.status === 'pending').length;
  const pendingRedemptions = redemptions.filter((r) => r.status === 'pending').length;

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          display: 'flex', alignItems: 'center', gap: 16,
          padding: '12px 20px', borderBottom: '1px solid var(--border)',
        }}
      >
        <button className="btn btn--ghost" style={{ padding: '6px 12px' }} onClick={() => navigate('/games')}>
          ← Games
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 18, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {game?.name ?? '…'}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
            <span style={{ fontSize: 11, color: 'var(--secondary)', fontWeight: 700, letterSpacing: 1 }}>
              GAME MASTER
            </span>
            <span style={{
              fontSize: 10, fontWeight: 800, color: 'var(--primary)', letterSpacing: 1,
              background: 'var(--surface-elevated)', borderRadius: 6, padding: '1px 6px',
            }}>
              {PHASE_LABEL[phase]}
            </span>
            {game?.practice && (
              <span style={{
                fontSize: 10, fontWeight: 800, color: 'var(--secondary)', letterSpacing: 1,
                border: '1px solid var(--secondary)', borderRadius: 6, padding: '1px 6px',
              }}>
                PRACTICE
              </span>
            )}
          </div>
        </div>
        {game?.practice && phase !== 'results' && (
          <button
            className="btn btn--ghost"
            style={{ padding: '8px 12px' }}
            onClick={() => { if (window.confirm('Reset this practice game? Clears all runtime data, revives players, and returns it to the lobby. Setup is kept.')) run(() => resetPracticeGame(gameId!)); }}
          >
            ↻ Reset
          </button>
        )}
        <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => setShowCodes(true)}>Codes</button>
        {phase !== 'results' ? (
          <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => navigate(`/games/${gameId}/runbook`)}>
            Runbook{runbookEntries.length ? ` (${runbookEntries.length})` : ''}
          </button>
        ) : (
          // Post-game: swap between the recap and the arena map.
          <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => setResultsMap((v) => !v)}>
            {resultsMap ? '← Results' : '🗺 Arena map'}
          </button>
        )}
        <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => setShowGmMessages(true)}>Co-GM</button>
        <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => setShowPlayers(true)}>
          Players ({players.length})
        </button>
      </header>

      <div style={{ flex: 1, minHeight: 0 }}>
        {phase === 'setup' && (
          <SetupView gameId={gameId!} busy={busy} run={run}
            onOpenLobby={() => run(() => openLobby(gameId!))}
            onEditSettings={() => setShowConfig(true)}
            onDelete={confirmDelete} />
        )}
        {phase === 'lobby' && (
          <LobbyView
            players={players}
            playerCode={game?.playerCode ?? '…'}
            busy={busy}
            onStart={confirmStart}
            onBack={() => run(() => reopenSetup(gameId!))}
            onDelete={confirmDelete}
          />
        )}
        {(phase === 'play' || phase === 'endgame' || phase === 'cleanup') && (
          <PlayView
            gameId={gameId!}
            phase={phase}
            remaining={remaining}
            aliveCount={aliveCount}
            activeCount={playerLocations.length}
            arrivalsCount={arrivals.length}
            notReporting={notReporting}
            sosPlayers={players.filter((p) => p.sos)}
            checkpoints={checkpoints}
            runbookEntries={runbookEntries}
            playerLocations={drawnLocations}
            sosUserIds={sosUserIds}
            deathMarkers={deathMarkers}
            boundary={game?.boundary}
            arrivals={arrivals}
            entryTrips={entryTrips}
            members={players}
            busy={busy}
            rationsEnabled={rationsEnabled}
            pendingRations={pendingRations}
            redemptionCount={redemptions.length}
            pendingRedemptions={pendingRedemptions}
            onOpenRedemptions={() => setShowRedemptions(true)}
            mapOverlay={game?.mapOverlay}
            placingRally={placingRally}
            rallyPoint={placingRally ? rallyDraft : rally}
            rallyDraftSet={!!rallyDraft}
            onPlaceRally={(coord) => setRallyDraft(coord)}
            onStartPlaceRally={() => { setPlacingRally(true); setRallyDraft(null); }}
            onCancelRally={() => { setPlacingRally(false); setRallyDraft(null); }}
            onConfirmEndgame={beginEndgame}
            onOpenRations={() => setShowRations(true)}
            onBroadcast={() => setShowBroadcast(true)}
            onAckSos={(userId) => run(() => ackSos(gameId!, userId))}
            onClearSos={(userId) => run(() => clearSos(gameId!, userId))}
            onOpenPlayers={() => setShowPlayers(true)}
            allDropsCleared={allDropsCleared}
            dropsCleared={dropsCleared}
            dropTotal={dropTotal}
            winnerName={game?.winnerName ?? null}
            // #84: declaring the victor deliberately does NOT run the unaccounted-player
            // check. Recovery is precisely the phase in which you find out somebody never
            // came back, so blocking its *start* on people being unaccounted-for would
            // withhold the tool for the problem. That check stays on Close Game, below.
            onDeclareVictor={() => {
              if (!window.confirm(
                'Declare the victor and open recovery?\n\nThe winner is announced now, and the game moves to recovery: everyone can see everyone on the map, every checkpoint becomes visible so people can navigate to the drops, and anyone can mark a drop collected. Tracking and safety alerts keep running. Nobody is pushed — people who have gone home stay gone.'
              )) return;
              run(() => startCleanup(gameId!));
            }}
            onReopenPlay={() => {
              if (!window.confirm(
                'Go back to play?\n\nUse this if the victory was called wrong. The winner is un-declared and play resumes. Checkpoints revealed for recovery stay visible — players who have seen the map cannot unsee it.'
              )) return;
              run(() => reopenPlay(gameId!));
            }}
            onEnd={() => {
              // #43: a practice game ends instantly (no block/confirm) — disposable, auto-deletes.
              if (game?.practice) { run(() => endGame(gameId!)); return; }
              // Block End Game while a player is unaccounted-for (#6): open unacked SOS
              // or no fresh fix. Hard override only — confirm past the warning to end.
              const unaccounted = unaccountedPlayers(players, lastFixByUser, now);
              if (unaccounted.length > 0) {
                const lines = unaccounted
                  .map((p) => `• ${p.displayName} — ${unaccountedReasonText(p, now, lastFixByUser)}`)
                  .join('\n');
                if (!window.confirm(
                  `${unaccounted.length} player(s) unaccounted-for — open safety alert or no recent location:\n\n${lines}\n\nCheck on them before ending. End anyway?`
                )) return;
              } else if (!window.confirm('End the game? This stops play for everyone and shows results.')) {
                return;
              }
              run(() => endGame(gameId!));
            }}
          />
        )}
        {phase === 'results' && resultsMap && (
          <ResultsMapView
            checkpoints={checkpoints}
            runbookEntries={runbookEntries}
            playerLocations={playerLocations}
            deathMarkers={deathMarkers}
            boundary={game?.boundary}
            mapOverlay={game?.mapOverlay}
            rallyPoint={rally}
          />
        )}
        {phase === 'results' && !resultsMap && (
          <ResultsView
            totalDuration={elapsed}
            players={players}
            winnerId={game?.winnerId ?? null}
            startedAtMs={game?.startedAt?.toMillis?.() ?? null}
            endedAtMs={game?.endedAt?.toMillis?.() ?? null}
            media={game?.media}
            gameId={gameId!}
            gmUid={user?.uid ?? ''}
            busy={busy}
            onArchive={archiveAndExit}
            onDelete={confirmDelete}
            onDone={() => navigate('/games')}
            onViewMap={() => setResultsMap(true)}
            onViewReport={() => setShowSummary(true)}
          />
        )}
      </div>

      {showSummary && (
        <SummaryModal
          gameId={gameId!}
          gameName={game?.name ?? 'game'}
          onClose={() => setShowSummary(false)}
        />
      )}
      {showCodes && (
        <CodesModal
          playerCode={game?.playerCode ?? ''}
          gmCode={secrets?.gmCode ?? game?.gmCode ?? ''}
          crewCode={secrets?.crewCode ?? game?.crewCode}
          onClose={() => setShowCodes(false)}
        />
      )}
      {showPlayers && (
        <PlayersModal
          gameId={gameId!}
          members={members}

          obligations={obligations}
          lastFixByUser={lastFixByUser}
          batteryByUser={batteryByUser}
          now={now}
          phase={phase}
          winnerId={game?.winnerId ?? null}
          onClose={() => setShowPlayers(false)}
        />
      )}
      {showBroadcast && (
        <BroadcastModal
          aliveCount={aliveCount}
          onSend={async (msg) => { await broadcast(msg); }}
          onClose={() => setShowBroadcast(false)}
        />
      )}
      {showGmMessages && (
        <GmMessagesModal
          gameId={gameId!}
          senderName={members.find((m) => m.userId === user?.uid)?.displayName ?? 'GM'}
          onClose={() => setShowGmMessages(false)}
        />
      )}
      {showConfig && (
        <ConfigModal gameId={gameId!} initial={gameConfig(game)} gameDateInitial={game?.gameDate ?? null} phase={phase} onClose={() => setShowConfig(false)} />
      )}
      {showRedemptions && (
        <RedemptionsModal
          gameId={gameId!}
          redemptions={redemptions}
          items={items}
          obligations={obligations}
          onClose={() => setShowRedemptions(false)}
        />
      )}
      {showRations && (
        <RationsModal
          gameId={gameId!}
          rations={rations}
          members={members}
          items={items}
          currentIndex={rationInterval(game, now)?.index ?? null}
          totalWindows={rationInterval(game, now)?.total ?? null}
          windowOpen={rationInterval(game, now)?.isOpen ?? false}
          enforceUnique={gameConfig(game).enforceUniqueRationCards}
          onClose={() => setShowRations(false)}
        />
      )}
    </div>
  );
}

// --- Setup ---

function SetupView({
  gameId, busy, run, onOpenLobby, onEditSettings, onDelete,
}: {
  gameId: string;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
  onOpenLobby: () => void;
  onEditSettings: () => void;
  onDelete: () => void;
}) {
  const { game, checkpoints, runbookEntries, members, items } = useGame();
  // #105: the numbered-card registry lives with the rest of the pre-game authoring.
  const [showItems, setShowItems] = useState(false);
  const [showRulebook, setShowRulebook] = useState(false); // #111
  const { user } = useAuth();
  const navigate = useNavigate();
  // #42 arena overlay authoring.
  const [overlayUrl, setOverlayUrl] = useState<string | null>(game?.mapOverlay?.url ?? null);
  const [overlayCorners, setOverlayCorners] = useState<{ latitude: number; longitude: number }[] | null>(
    game?.mapOverlay?.corners ?? null
  );
  const [overlayOpacity, setOverlayOpacity] = useState<number>(game?.mapOverlay?.opacity ?? 0.7);
  const [editingOverlay, setEditingOverlay] = useState(false);
  const [overlayBusy, setOverlayBusy] = useState(false);

  // `gamePhase(null)` resolves to 'setup', so this component mounts before the game doc
  // has loaded and the initial state above captures `null`. Seed from the overlay the
  // first time it actually arrives — without this, a GM returning to a game that already
  // has an overlay sees it drawn on the map but "no overlay set" in the sidebar, with no
  // way to edit or remove it. Only seeds once, so it never clobbers in-progress edits.
  const overlaySeededRef = useRef(false);
  useEffect(() => {
    const ov = game?.mapOverlay;
    if (overlaySeededRef.current || !ov?.url) return;
    overlaySeededRef.current = true;
    setOverlayUrl(ov.url);
    setOverlayCorners(ov.corners ?? null);
    setOverlayOpacity(ov.opacity ?? 0.7);
  }, [game?.mapOverlay]);

  // Stable identity for the live authoring preview — a fresh object literal here would
  // re-run the map's overlay sync on every render.
  const previewOverlay = useMemo(
    () =>
      editingOverlay && overlayUrl && overlayCorners
        ? { url: overlayUrl, corners: overlayCorners, opacity: overlayOpacity }
        : null,
    [editingOverlay, overlayUrl, overlayCorners, overlayOpacity]
  );
  const entriesByCp = new Map<string, RunbookEntry[]>();
  for (const e of runbookEntries) {
    // #97: an unarmed trap kit has no checkpoint yet — the arming *player* chooses the
    // site by standing at it. It belongs to no pin until then.
    if (!e.checkpointId) continue;
    const list = entriesByCp.get(e.checkpointId) ?? [];
    list.push(e);
    entriesByCp.set(e.checkpointId, list);
  }
  const cpEntries = (id: string): RunbookEntry[] => entriesByCp.get(id) ?? [];
  const [drawing, setDrawing] = useState(false); // rectangle drag
  const [drawingPoly, setDrawingPoly] = useState(false); // polygon draw/edit (#39)
  // Slim placement modal — new checkpoints only (name + icon + radius).
  const [newCpCoord, setNewCpCoord] = useState<{ latitude: number; longitude: number } | null>(null);
  // Full behavior editor — for existing checkpoints.
  const [behaviorCheckpointId, setBehaviorCheckpointId] = useState<string | null>(null);
  const behaviorCp = checkpoints.find((c) => c.id === behaviorCheckpointId) ?? null;
  const [showRules, setShowRules] = useState(false);

  // GPX waypoint import — parsed file awaiting the GM's confirmation.
  const [gpx, setGpx] = useState<{ parsed: GpxParseResult; fileName: string } | null>(null);
  // #103 checkpoint CSV — the picked file, awaiting the dry-run diff.
  const [cpCsv, setCpCsv] = useState<{ name: string; text: string } | null>(null);

  function exportCheckpointsCsv() {
    const stamp = new Date().toISOString().slice(0, 10);
    const safe = (game?.name ?? 'game').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    downloadCsv(`${safe}-checkpoints-${stamp}.csv`, checkpointsToCsv(checkpoints));
  }

  async function handleCheckpointCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // let the same file be picked again after a fix
    if (!file) return;
    try {
      setCpCsv({ name: file.name, text: await file.text() });
    } catch (err) {
      window.alert(friendlyError(err));
    }
  }

  async function handleGpxFile(file: File) {
    // Same #64 gate as map placement: without a boundary there's nothing to import into.
    if (!game?.boundary) {
      window.alert('Draw the play boundary first — checkpoints must sit inside it.');
      return;
    }
    try {
      const parsed = parseGpxWaypoints(await file.text());
      if (parsed.waypoints.length === 0) {
        const { trackPoints, routePoints } = parsed.skipped;
        window.alert(
          `That file has no waypoints — only ${trackPoints} track point(s) and ${routePoints} route point(s), ` +
            'which this importer skips on purpose. Export your points as GPX waypoints and try again.'
        );
        return;
      }
      setGpx({ parsed, fileName: file.name });
    } catch (err) {
      window.alert(friendlyError(err));
    }
  }

  function handleMapClick(coord: { latitude: number; longitude: number }) {
    // #64: a checkpoint must sit inside the play area, or the geofence can never fire it.
    if (!game?.boundary) {
      window.alert('Draw the play boundary first — checkpoints must sit inside it.');
      return;
    }
    if (!pointInBoundary(coord.latitude, coord.longitude, game.boundary)) {
      window.alert('That spot is outside the play area. Place the checkpoint inside the boundary.');
      return;
    }
    setNewCpCoord(coord);
  }

  async function handleBoundaryDrawn(b: MapBoundary) {
    // Rectangle is one-shot (exit after); polygon stays active so the GM can keep
    // adjusting vertices until they click Done (#39).
    if (!b.polygon) setDrawing(false);
    await run(() => updateGameConfig(gameId, { boundary: b }));
  }

  // --- #42 arena overlay ---
  async function handleOverlayFile(file: File) {
    if (!game?.boundary) { window.alert('Draw the play boundary first — the overlay starts framed to it.'); return; }
    if (!user) return;
    setOverlayBusy(true);
    try {
      const url = await uploadArenaOverlay(gameId, user.uid, file);
      setOverlayUrl(url);
      // Seed corners from the boundary bbox (TL,TR,BR,BL) so the GM starts from a sane quad.
      if (!overlayCorners) setOverlayCorners(boundaryQuad(game.boundary));
      setEditingOverlay(true);
    } catch (err) { window.alert(friendlyError(err)); }
    finally { setOverlayBusy(false); }
  }

  function updateOverlayCorner(i: number, coord: { latitude: number; longitude: number }) {
    setOverlayCorners((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[i] = coord;
      return next;
    });
  }

  async function saveOverlay() {
    if (!overlayUrl || !overlayCorners || !user) return;
    await run(() => setMapOverlay(gameId, { url: overlayUrl, corners: overlayCorners, opacity: overlayOpacity }, user.uid));
    setEditingOverlay(false);
  }

  async function removeOverlay() {
    if (!user) return;
    if (!window.confirm('Remove the arena overlay from this game?')) return;
    await run(() => setMapOverlay(gameId, null, user.uid));
    setOverlayUrl(null);
    setOverlayCorners(null);
    setEditingOverlay(false);
  }

  return (
    <div style={{ height: '100%', display: 'flex' }}>
      <div style={{ flex: 1, position: 'relative' }}>
        <GameMap
          checkpoints={checkpoints}
          runbookEntries={runbookEntries}
          playerLocations={[]}
          boundary={game?.boundary}
          editMode={!drawingPoly && !editingOverlay}
          drawingBoundary={drawing}
          drawingPolygon={drawingPoly}
          mapOverlay={previewOverlay ?? game?.mapOverlay}
          overlayCorners={editingOverlay ? overlayCorners : null}
          onOverlayCornerDrag={updateOverlayCorner}
          onMapClick={handleMapClick}
          onCheckpointClick={(cp) => setBehaviorCheckpointId(cp.id)}
          onBoundaryDrawn={handleBoundaryDrawn}
        />
        {(drawing || drawingPoly) && (
          <div style={{
            position: 'absolute', top: 12, left: 12, right: 12, textAlign: 'center',
            background: 'rgba(0,0,0,0.75)', color: '#fff', padding: '8px 12px', borderRadius: 8, fontSize: 13,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12,
          }}>
            <span>
              {drawing
                ? 'Click and drag on the map to draw a rectangular boundary.'
                : 'Click to add points, double-click to finish. Drag points to adjust — saves automatically.'}
            </span>
            {drawingPoly && (
              <button className="btn" style={{ padding: '4px 12px', fontSize: 13 }} onClick={() => setDrawingPoly(false)}>Done</button>
            )}
          </div>
        )}
      </div>

      <aside style={{
        width: 320, borderLeft: '1px solid var(--border)', padding: 20,
        display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto',
      }}>
        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.5 }}>
          Set up your game. Draw the play area, add checkpoints, write rules, then open it to players.
        </p>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Play boundary</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {game?.boundary
              ? game.boundary.polygon && game.boundary.polygon.length >= 3
                ? `Polygon set ✓ (${game.boundary.polygon.length} points)`
                : 'Rectangle set ✓'
              : 'Not set yet'}
          </span>
          <button
            className={`btn ${drawing ? 'btn--ghost' : ''}`}
            onClick={() => { setDrawingPoly(false); setDrawing((d) => !d); }}
          >
            {drawing ? 'Cancel drawing' : 'Draw rectangle'}
          </button>
          <button
            className={`btn ${drawingPoly ? 'btn--ghost' : 'btn--secondary'}`}
            onClick={() => { setDrawing(false); setDrawingPoly((d) => !d); }}
          >
            {drawingPoly ? 'Done editing polygon' : game?.boundary?.polygon ? 'Edit polygon' : 'Draw polygon'}
          </button>
        </div>

        {/* #42: arena map overlay */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Arena overlay</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {overlayUrl
              ? editingOverlay
                ? 'Drag the 4 corner handles to fit your map image, then Save.'
                : 'Overlay set ✓'
              : 'Upload an arena map image to overlay it on the live map.'}
          </span>
          {overlayUrl && (
            <img src={overlayUrl} alt="Arena overlay" style={{ width: '100%', borderRadius: 8, border: '1px solid var(--border)', maxHeight: 120, objectFit: 'contain', background: 'var(--surface-elevated)' }} />
          )}
          <label className="btn btn--ghost" style={{ cursor: 'pointer', textAlign: 'center' }}>
            {overlayBusy ? 'Uploading…' : overlayUrl ? 'Replace image' : 'Upload image'}
            <input
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              disabled={overlayBusy}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleOverlayFile(f); e.target.value = ''; }}
            />
          </label>
          {overlayUrl && (
            <>
              <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Opacity: {Math.round(overlayOpacity * 100)}%
                <input
                  type="range" min={0.1} max={1} step={0.05} value={overlayOpacity}
                  style={{ width: '100%' }}
                  onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                />
              </label>
              {editingOverlay ? (
                <button className="btn" onClick={saveOverlay} disabled={overlayBusy}>Save overlay</button>
              ) : (
                <button className="btn btn--ghost" onClick={() => { if (!overlayCorners && game?.boundary) setOverlayCorners(boundaryQuad(game.boundary)); setEditingOverlay(true); }}>
                  Edit corners
                </button>
              )}
              <button className="btn btn--ghost" onClick={removeOverlay} disabled={overlayBusy} style={{ color: 'var(--danger)' }}>
                Remove overlay
              </button>
            </>
          )}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <strong>Checkpoints ({checkpoints.length})</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Click the map to place a checkpoint. Click a name to set its visibility; author its behavior in the Runbook.
          </span>
          {checkpoints.map((cp) => {
            const meta = KIND_META[checkpointKind(cpEntries(cp.id))];
            const iconEmoji = checkpointIconEmoji(cp.icon);
            return (
              <div key={cp.id} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <button
                  className="btn btn--ghost"
                  style={{ flex: 1, justifyContent: 'flex-start', gap: 8, padding: '8px 10px', textAlign: 'left' }}
                  onClick={() => setBehaviorCheckpointId(cp.id)}
                >
                  <span style={{ fontSize: 16, flexShrink: 0 }}>{iconEmoji}</span>
                  <span style={{ flex: 1, fontWeight: 600 }}>{cp.name}</span>
                  <span style={{ color: meta.color, fontSize: 11, flexShrink: 0 }}>{meta.emoji}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 11, flexShrink: 0 }}>
                    {behaviorSummary(cpEntries(cp.id))} · {cp.radius}m
                  </span>
                  {/*
                    #110: a surveyed site versus one guessed on a map. The distinction feeds
                    #100 — a map guess and a stood-on coordinate differ by more than the
                    geofence radius often enough that the post-mortem was attributing some
                    of that error to the GPS fix.
                  */}
                  {cp.placedAt && (
                    <span
                      title={
                        `Confirmed on the ground by ${cp.placedByName ?? 'a GM'}` +
                        (cp.placedAccuracy != null ? ` (±${cp.placedAccuracy} m)` : '') +
                        (cp.manifest ? ` — ${cp.manifest}` : '')
                      }
                      style={{ color: 'var(--success)', fontSize: 11, flexShrink: 0 }}
                    >
                      📍
                    </span>
                  )}
                </button>
              </div>
            );
          })}
          <label className="btn btn--ghost" style={{ cursor: 'pointer', justifyContent: 'center', textAlign: 'center' }}>
            Import GPX waypoints
            <input
              type="file"
              accept=".gpx,application/gpx+xml,application/xml,text/xml"
              style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleGpxFile(f); e.target.value = ''; }}
            />
          </label>
          {/*
            #103: the checkpoint half of the CSV loop. Export is the load-bearing direction —
            coordinates come from the map, and this is what makes the planning workbook's
            location column trustworthy rather than hand-copied.
          */}
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="btn btn--ghost"
              style={{ flex: 1, justifyContent: 'center' }}
              onClick={exportCheckpointsCsv}
              disabled={checkpoints.length === 0}
              title="Download these checkpoints as a spreadsheet"
            >
              ⬇ Export CSV
            </button>
            <label
              className="btn btn--ghost"
              style={{ flex: 1, cursor: 'pointer', justifyContent: 'center', textAlign: 'center' }}
              title="Update names, radii, icons and positions from a spreadsheet"
            >
              ⬆ Import CSV
              <input
                type="file"
                accept=".csv,text/csv"
                style={{ display: 'none' }}
                onChange={handleCheckpointCsvFile}
              />
            </label>
          </div>
          {checkpoints.length > 0 && (
            <button className="btn btn--ghost" style={{ justifyContent: 'center' }} onClick={() => navigate(`/games/${gameId}/runbook`)}>
              Open Runbook editor →
            </button>
          )}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Rules</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {game?.rules?.trim() ? 'Rules written ✓' : 'None yet — optional'}
          </span>
          <button className="btn btn--ghost" onClick={() => setShowRules(true)}>Edit briefing text</button>
          {/*
            #111: the numbered set, separate from the free-text briefing above. Day 1's 38
            rules never left the workbook because this field was the only place to put them
            and it is shown once, in the tutorial. The rulebook is readable mid-game.
          */}
          <button className="btn btn--ghost" onClick={() => setShowRulebook(true)}>
            Numbered rulebook
          </button>
        </div>
        {showRulebook && (
          <RulebookModal gameId={gameId} members={members} onClose={() => setShowRulebook(false)} />
        )}

        {/*
          #105: the numbered-card registry. Four tabs of the planning workbook carry this
          one table, and until now the app had a single card field — an optional number on
          a ration submission.
        */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Numbered cards</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {items.length === 0
              ? 'None registered — optional'
              : `${items.length} registered · ${items.filter((i) => i.consumedAt).length} spent`}
          </span>
          <button className="btn btn--ghost" onClick={() => setShowItems(true)}>
            Rations, vouchers, medkits & kits
          </button>
        </div>
        {showItems && (
          <ItemsModal
            gameId={gameId}
            items={items}
            checkpoints={checkpoints}
            roster={members
              .filter((m) => m.role === 'player')
              .map((m) => ({ userId: m.userId, displayName: m.displayName }))}
            playersAlive={members.filter((m) => m.role === 'player' && !m.out).length}
            onClose={() => setShowItems(false)}
          />
        )}

        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <strong>Game settings</strong>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {(gameConfig(game).durationMinutes / 60).toFixed(1).replace(/\.0$/, '')}h game · duration, winner, battery saver
          </span>
          <button className="btn btn--ghost" onClick={onEditSettings}>Edit settings</button>
        </div>

        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button className="btn btn--block" onClick={onOpenLobby} disabled={busy}>
            Open to Players
          </button>
          <button
            className="btn btn--ghost btn--block"
            onClick={onDelete}
            disabled={busy}
            style={{ color: 'var(--danger)' }}
          >
            Delete game
          </button>
        </div>
      </aside>

      {newCpCoord && (
        <NewCheckpointModal
          gameId={gameId}
          coord={newCpCoord}
          existingCount={checkpoints.length}
          onClose={(andConfigure) => {
            setNewCpCoord(null);
            if (andConfigure) setBehaviorCheckpointId(andConfigure);
          }}
        />
      )}
      {behaviorCp && (
        <CheckpointBehaviorModal
          gameId={gameId}
          cp={behaviorCp}
          onClose={() => setBehaviorCheckpointId(null)}
        />
      )}
      {showRules && (
        <RulesModal gameId={gameId} initial={game?.rules ?? ''} onClose={() => setShowRules(false)} />
      )}
      {cpCsv && (
        <CheckpointImportModal
          gameId={gameId}
          fileName={cpCsv.name}
          text={cpCsv.text}
          existing={checkpoints}
          boundary={game?.boundary}
          onClose={() => setCpCsv(null)}
        />
      )}
      {gpx && game?.boundary && (
        <GpxImportModal
          gameId={gameId}
          parsed={gpx.parsed}
          fileName={gpx.fileName}
          boundary={game.boundary}
          existingCount={checkpoints.length}
          onClose={() => setGpx(null)}
        />
      )}
    </div>
  );
}

/** Slim placement modal — new checkpoints only (name + icon + radius). */
function NewCheckpointModal({
  gameId, coord, existingCount, onClose,
}: {
  gameId: string;
  coord: { latitude: number; longitude: number };
  existingCount: number;
  onClose: (andConfigure?: string) => void;
}) {
  const [name, setName] = useState(`Checkpoint ${existingCount + 1}`);
  const [radius, setRadius] = useState('100');
  const [icon, setIcon] = useState(DEFAULT_CHECKPOINT_ICON);
  const [busy, setBusy] = useState(false);

  const labelStyle = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5 } as const;

  async function save(andConfigure = false) {
    if (!name.trim()) { window.alert('Enter a checkpoint name'); return; }
    const r = parseInt(radius, 10);
    if (isNaN(r) || r < 10) { window.alert('Enter a valid radius (minimum 10m)'); return; }
    setBusy(true);
    try {
      const created = await addCheckpoint(gameId, {
        name: name.trim(), latitude: coord.latitude, longitude: coord.longitude, radius: r, icon,
      });
      onClose(andConfigure ? created.id : undefined);
    } catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  return (
    <Modal title="New Checkpoint" onClose={() => onClose()}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📍 {coord.latitude.toFixed(5)}, {coord.longitude.toFixed(5)}
      </div>
      <div className="field">
        <label>Name</label>
        <input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Detection Radius (meters)</label>
        <input className="input" type="number" value={radius} onChange={(e) => setRadius(e.target.value)} />
      </div>
      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>Map icon</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {Object.entries(CHECKPOINT_ICON_EMOJIS).map(([key, emoji]) => (
            <button
              key={key}
              type="button"
              onClick={() => setIcon(key)}
              title={key}
              style={{
                width: 40, height: 40, borderRadius: 8, fontSize: 18, cursor: 'pointer',
                border: `1px solid ${key === icon ? 'var(--primary)' : 'var(--border)'}`,
                background: key === icon ? 'rgba(212,137,63,0.15)' : 'transparent',
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>
      <button className="btn btn--block" onClick={() => save(true)} disabled={busy}>Add &amp; configure</button>
      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={() => onClose()} disabled={busy}>Cancel</button>
        <button className="btn btn--secondary" style={{ flex: 1 }} onClick={() => save(false)} disabled={busy}>Just add</button>
      </div>
    </Modal>
  );
}


/**
 * GPX waypoint import (setup only). Previews the file's `<wpt>` markers, lets the GM
 * drop any they don't want, and writes the rest as checkpoints in one batch.
 *
 * Imported checkpoints are inert: they get no runbook entries, so crossing one only
 * pings the GM until behavior is authored in the Runbook editor.
 */
function GpxImportModal({
  gameId, parsed, fileName, boundary, existingCount, onClose,
}: {
  gameId: string;
  parsed: GpxParseResult;
  fileName: string;
  boundary: MapBoundary;
  existingCount: number;
  onClose: () => void;
}) {
  const [radius, setRadius] = useState('100');
  const [icon, setIcon] = useState(DEFAULT_CHECKPOINT_ICON);
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  const [expand, setExpand] = useState(true);
  const [busy, setBusy] = useState(false);

  const labelStyle = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5 } as const;

  const selected = parsed.waypoints.filter((_, i) => !excluded.has(i));
  // #64: a checkpoint outside the play area can never fire, so flag those up front.
  const outsideCount = selected.filter((w) => !pointInBoundary(w.latitude, w.longitude, boundary)).length;
  const hasPolygon = Array.isArray(boundary.polygon) && boundary.polygon.length >= 3;
  const skippedTotal = parsed.skipped.trackPoints + parsed.skipped.routePoints;

  function toggle(i: number) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });
  }

  async function doImport() {
    if (selected.length === 0) { window.alert('Select at least one waypoint.'); return; }
    const r = parseInt(radius, 10);
    if (isNaN(r) || r < 10) { window.alert('Enter a valid radius (minimum 10m)'); return; }
    const willExpand = expand && outsideCount > 0;
    if (outsideCount > 0 && !willExpand) {
      const ok = window.confirm(
        outsideCount + ' waypoint(s) sit outside the play area. They will be created, but the ' +
        'geofence can never fire them until you widen the boundary. Import anyway?'
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      if (willExpand) {
        await updateGameConfig(gameId, { boundary: expandBoundary(boundary, selected) });
      }
      await importCheckpoints(gameId, selected, { radius: r, icon, startOrder: existingCount });
      onClose();
    } catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  return (
    <Modal title="Import GPX waypoints" onClose={onClose}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📄 {fileName} — {parsed.waypoints.length} waypoint{parsed.waypoints.length === 1 ? '' : 's'}
        {skippedTotal > 0 && (
          <>
            {' · '}skipped {parsed.skipped.trackPoints} track and {parsed.skipped.routePoints} route
            {' '}point{skippedTotal === 1 ? '' : 's'}
          </>
        )}
      </div>

      <div className="field">
        <label>Detection radius for all (meters)</label>
        <input className="input" type="number" value={radius} onChange={(e) => setRadius(e.target.value)} />
      </div>

      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>Map icon for all</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {Object.entries(CHECKPOINT_ICON_EMOJIS).map(([key, emoji]) => (
            <button
              key={key}
              type="button"
              onClick={() => setIcon(key)}
              title={key}
              style={{
                width: 40, height: 40, borderRadius: 8, fontSize: 18, cursor: 'pointer',
                border: '1px solid ' + (key === icon ? 'var(--primary)' : 'var(--border)'),
                background: key === icon ? 'rgba(212,137,63,0.15)' : 'transparent',
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>
          Waypoints ({selected.length} of {parsed.waypoints.length} selected)
        </div>
        <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          {parsed.waypoints.map((w, i) => {
            const inside = pointInBoundary(w.latitude, w.longitude, boundary);
            return (
              <label
                key={i}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', cursor: 'pointer',
                  borderTop: i === 0 ? 'none' : '1px solid var(--border)',
                  opacity: excluded.has(i) ? 0.45 : 1,
                }}
              >
                <input type="checkbox" checked={!excluded.has(i)} onChange={() => toggle(i)} />
                <span style={{ flex: 1, fontWeight: 600, fontSize: 13 }}>{w.name}</span>
                {!inside && (
                  <span title="Outside the play area" style={{ fontSize: 11, color: 'var(--danger)' }}>outside</span>
                )}
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {w.latitude.toFixed(4)}, {w.longitude.toFixed(4)}
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {outsideCount > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={expand} onChange={(e) => setExpand(e.target.checked)} />
            <span>Expand the play area to fit all {outsideCount} outside waypoint(s)</span>
          </label>
          {expand && hasPolygon && (
            <span style={{ fontSize: 12, color: 'var(--primary)' }}>
              ⚠️ Your play area is a drawn polygon. Expanding keeps every part of it, but fills in
              any concave bite — the new shape is the convex hull around it plus these waypoints.
            </span>
          )}
        </div>
      )}

      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        Imported checkpoints have no behavior yet — crossing one just pings you. Author what they
        do in the Runbook editor.
      </span>

      <button className="btn btn--block" onClick={doImport} disabled={busy}>
        {busy ? 'Importing…' : 'Import ' + selected.length + ' checkpoint' + (selected.length === 1 ? '' : 's')}
      </button>
      <button className="btn btn--ghost btn--block" onClick={onClose} disabled={busy}>Cancel</button>
    </Modal>
  );
}

/** Placement + visibility editor for an existing checkpoint (#60). Behavior (runbook
 * entries) is authored on the standalone Runbook editor; this owns name/icon/radius +
 * who can see the marker, and links out to the Runbook. */
function CheckpointBehaviorModal({
  gameId, cp, onClose,
}: {
  gameId: string;
  cp: Checkpoint;
  onClose: () => void;
}) {
  const { checkpoints: liveCheckpoints, members, runbookEntries, scheduledEvents, phase } = useGame();
  const navigate = useNavigate();
  const liveCp = liveCheckpoints.find((c) => c.id === cp.id) ?? cp;
  const players = members.filter((m) => m.role === 'player');
  // Highest priority first — the order the geofence resolves a crossing in (#60).
  const cpEntries = runbookEntries
    .filter((e) => e.checkpointId === cp.id)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  // In-place runbook authoring (#60): 'new' opens a blank entry on this checkpoint, an
  // entry object edits it. Rendered as a modal stacked over this one.
  const [editingEntry, setEditingEntry] = useState<RunbookEntry | 'new' | null>(null);

  const labelStyle = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5 } as const;

  const [name, setName] = useState(liveCp.name);
  const [radius, setRadius] = useState(String(liveCp.radius));
  const [icon, setIcon] = useState(liveCp.icon ?? DEFAULT_CHECKPOINT_ICON);

  // Visibility / reveal (#60)
  const [visibility, setVisibility] = useState<CheckpointVisibility>(liveCp.visibility ?? 'hidden');
  const [revealTrigger, setRevealTrigger] = useState<RevealTrigger>(liveCp.reveal?.trigger ?? 'player');
  const [revealAudience, setRevealAudience] = useState<RevealAudience>(liveCp.reveal?.audience ?? 'all');
  const [revealOffset, setRevealOffset] = useState(liveCp.reveal?.offsetMinutes != null ? String(liveCp.reveal.offsetMinutes) : '');
  const [recipients, setRecipients] = useState<string[]>(liveCp.reveal?.recipientPlayerIds ?? []);
  const toggleRecipient = (id: string) =>
    setRecipients((r) => (r.includes(id) ? r.filter((x) => x !== id) : [...r, id]));

  const [busy, setBusy] = useState(false);

  function buildReveal(): CheckpointReveal | undefined {
    if (visibility !== 'shown-on-trigger') return undefined;
    const aud: RevealAudience = revealTrigger === 'player' ? 'triggerer' : revealAudience;
    const reveal: CheckpointReveal = { trigger: revealTrigger, audience: aud };
    if (revealTrigger === 'timed') reveal.offsetMinutes = Math.max(0, Math.round(Number(revealOffset) || 0));
    if (aud === 'specific-players') reveal.recipientPlayerIds = recipients;
    return reveal;
  }

  async function save() {
    if (!name.trim()) { window.alert('Enter a checkpoint name'); return; }
    const r = parseInt(radius, 10);
    if (isNaN(r) || r < 10) { window.alert('Enter a valid radius (minimum 10m)'); return; }

    const reveal = buildReveal();
    if (visibility === 'shown-on-trigger' && reveal?.audience === 'specific-players' && recipients.length === 0) {
      window.alert('Pick at least one player for a sponsor drop, or choose "All players".');
      return;
    }
    const isTimedReveal = visibility === 'shown-on-trigger' && revealTrigger === 'timed';
    if (isTimedReveal) {
      // #63: a timed reveal at +0 (or blank/negative) min makes no sense — require > 0.
      const offsetErr = requireMinInt(Math.round(Number(revealOffset)), 1, 'Reveal time (minutes after start)');
      if (offsetErr) { window.alert(offsetErr); return; }
    }
    const revealOffsetMins = isTimedReveal ? Math.round(Number(revealOffset)) : null;

    const updates: Record<string, unknown> = {
      name: name.trim(),
      radius: r,
      icon,
      visibility,
      reveal: reveal ?? deleteField(),
    };

    setBusy(true);
    try {
      await updateCheckpoint(gameId, cp.id, updates as Partial<Omit<Checkpoint, 'id'>>);
      await setRevealSchedule(gameId, cp.id, revealOffsetMins);
      onClose();
    } catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  async function remove() {
    // #25: warn if a separately-authored, still-pending reveal-checkpoint event points at
    // this checkpoint — it'll be left dangling (never fire) after deletion. The checkpoint's
    // own paired timed reveal (`reveal_<id>`) is auto-cleaned by deleteCheckpoint, so exclude it.
    const dangling = scheduledEvents.filter(
      (e) => e.type === 'reveal-checkpoint' && e.checkpointId === cp.id && e.firedAt == null && e.id !== `reveal_${cp.id}`
    );
    const danglingWarning = dangling.length > 0
      ? `\n\n⚠ A scheduled reveal still points at this checkpoint — it won't fire after deletion.`
      : '';
    if (!window.confirm(`Delete "${liveCp.name}"? This also deletes its runbook entries.${danglingWarning} This cannot be undone.`)) return;
    setBusy(true);
    try {
      await deleteCheckpoint(gameId, cp.id);
      // Clean up the now-orphaned reveal rows too, so the run-sheet doesn't carry dead pointers.
      for (const e of dangling) await deleteScheduledEvent(gameId, e.id).catch(() => {});
      onClose();
    }
    catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  async function revealNow() {
    try {
      await revealCheckpointNow(gameId, liveCp);
      window.alert(`${liveCp.name} is now visible to players.`);
    } catch (err) { window.alert(friendlyError(err)); }
  }

  return (
    <Modal title={`${liveCp.name} — Configure`} onClose={onClose}>
      {/* Placement */}
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📍 {liveCp.latitude.toFixed(5)}, {liveCp.longitude.toFixed(5)}
      </div>
      <div className="field">
        <label>Name</label>
        <input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Detection Radius (meters)</label>
        <input className="input" type="number" value={radius} onChange={(e) => setRadius(e.target.value)} />
      </div>
      <div>
        <div style={{ ...labelStyle, marginBottom: 8 }}>Map icon</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {Object.entries(CHECKPOINT_ICON_EMOJIS).map(([key, emoji]) => (
            <button
              key={key}
              type="button"
              onClick={() => setIcon(key)}
              title={key}
              style={{
                width: 40, height: 40, borderRadius: 8, fontSize: 18, cursor: 'pointer',
                border: `1px solid ${key === icon ? 'var(--primary)' : 'var(--border)'}`,
                background: key === icon ? 'rgba(212,137,63,0.15)' : 'transparent',
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>

      {/* Player visibility (#60) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={labelStyle}>Player visibility</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {VIS_ORDER.map((v) => {
            const active = v === visibility;
            return (
              <button key={v} type="button" onClick={() => setVisibility(v)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 20, cursor: 'pointer', fontSize: 13, fontWeight: 600, border: `1px solid ${active ? 'var(--secondary)' : 'var(--border)'}`, background: active ? 'rgba(90,126,78,0.18)' : 'transparent', color: active ? 'var(--secondary)' : 'var(--text-secondary)' }}>
                <span>{VIS_META[v].emoji}</span>{VIS_META[v].label}
              </button>
            );
          })}
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{VIS_META[visibility].hint}</span>
        {visibility === 'shown-on-trigger' && (
          <>
            <span style={labelStyle}>Reveal when</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {([{ v: 'player', label: 'On crossing' }, { v: 'timed', label: 'At a set time' }, { v: 'gm', label: 'When I tap' }] as { v: RevealTrigger; label: string }[]).map((o) => (
                <button key={o.v} type="button" className={revealTrigger === o.v ? 'btn' : 'btn btn--ghost'} style={{ flex: 1, padding: '8px 10px', fontSize: 12 }} onClick={() => setRevealTrigger(o.v)}>{o.label}</button>
              ))}
            </div>
            {revealTrigger === 'player' && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Becomes visible to the player who crosses it (a trap they now know).</span>}
            {revealTrigger === 'timed' && (
              <div className="field">
                <label>Minutes after start</label>
                <input className="input" type="number" value={revealOffset} onChange={(e) => setRevealOffset(e.target.value)} placeholder="e.g. 60" />
              </div>
            )}
            {revealTrigger !== 'player' && (
              <>
                <span style={labelStyle}>Reveal to</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  {([{ v: 'all', label: 'All players' }, { v: 'specific-players', label: 'Specific players' }] as { v: RevealAudience; label: string }[]).map((o) => (
                    <button key={o.v} type="button" className={revealAudience === o.v ? 'btn' : 'btn btn--ghost'} style={{ flex: 1, padding: '8px 10px', fontSize: 12 }} onClick={() => setRevealAudience(o.v)}>{o.label}</button>
                  ))}
                </div>
                {revealAudience === 'specific-players' && (
                  players.length === 0
                    ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No players have joined yet — they'll appear here once they do.</span>
                    : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--border)', borderRadius: 10, padding: 8 }}>
                        {players.map((p) => (
                          <label key={p.userId} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '4px 6px' }}>
                            <input type="checkbox" checked={recipients.includes(p.userId)} onChange={() => toggleRecipient(p.userId)} />
                            <span>{p.displayName}</span>
                          </label>
                        ))}
                      </div>
                    )
                )}
              </>
            )}
            {revealTrigger === 'gm' && (
              <button type="button" className="btn btn--secondary" onClick={revealNow}>
                {liveCp.revealedAt ? 'Revealed — reveal again' : 'Reveal now'}
              </button>
            )}
          </>
        )}
      </div>

      {/* Runbook — authored in place, straight off the map marker (#60/#80). */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        <span style={labelStyle}>Runbook ({cpEntries.length})</span>
        {cpEntries.length === 0 ? (
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Nothing happens here yet. Add an entry — a hazard, a boon, an arrival queue, a timed or GM-prompted event.
          </span>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {cpEntries.map((e) => {
              const meta = KIND_META[e.effect?.kind ?? 'gm-notify'];
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => setEditingEntry(e)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                    padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                    border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)',
                  }}
                >
                  <span>{meta.emoji}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {e.name}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                    {TRIGGER_META[e.trigger].label} · p{e.priority ?? 0}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <button type="button" className="btn btn--secondary" onClick={() => setEditingEntry('new')}>
          + Add runbook entry
        </button>
        {(phase === 'play' || phase === 'endgame') && (
          // #67: a lingering player is re-evaluated every `tripIntervalMinutes`, so an entry
          // authored now can fire for someone already standing inside — no re-entry needed.
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            ⚠ The game is live — an entry you add now can fire within minutes for a player already
            inside this checkpoint, without them re-entering.
          </span>
        )}
        <button type="button" className="btn btn--ghost" style={{ fontSize: 12, padding: '6px 10px' }} onClick={() => { onClose(); navigate(`/games/${gameId}/runbook?cp=${cp.id}`); }}>
          Open the full Runbook →
        </button>
      </div>

      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
        <button className="btn" style={{ flex: 1 }} onClick={save} disabled={busy}>Save</button>
      </div>
      <button className="btn btn--danger" onClick={remove} disabled={busy}>Delete checkpoint</button>

      {editingEntry && (
        <Modal
          title={editingEntry === 'new' ? `New entry — ${liveCp.name}` : `Edit entry — ${liveCp.name}`}
          maxWidth={640}
          onClose={() => setEditingEntry(null)}
        >
          <EntryEditor
            key={editingEntry === 'new' ? `new:${cp.id}` : editingEntry.id}
            gameId={gameId}
            entry={editingEntry === 'new' ? null : editingEntry}
            newCheckpointId={editingEntry === 'new' ? cp.id : null}
            checkpoints={liveCheckpoints}
            players={players}
            onSaved={() => setEditingEntry(null)}
            onDeleted={() => setEditingEntry(null)}
            showHeading={false}
          />
        </Modal>
      )}
    </Modal>
  );
}


function RulesModal({ gameId, initial, onClose }: { gameId: string; initial: string; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await updateGameConfig(gameId, { rules: text.trim() }); onClose(); }
    catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }
  return (
    <Modal title="Game Rules" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        Players see these in their tutorial before the game starts.
      </p>
      <textarea
        className="input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={6}
        placeholder="e.g. Stay inside the boundary. First to all checkpoints wins. No vehicles."
        style={{ resize: 'vertical' }}
      />
      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
        <button className="btn" style={{ flex: 1 }} onClick={save} disabled={busy}>Save</button>
      </div>
    </Modal>
  );
}

// --- Lobby ---

function LobbyView({
  players, playerCode, busy, onStart, onBack, onDelete,
}: {
  players: GameMember[];
  playerCode: string;
  busy: boolean;
  onStart: () => void;
  onBack: () => void;
  onDelete: () => void;
}) {
  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 700, letterSpacing: 1 }}>PLAYER CODE</div>
        <CopyableCode code={playerCode} big />
        <JoinQr code={playerCode} />
      </div>
      <h3 style={{ margin: 0 }}>{players.length} player{players.length === 1 ? '' : 's'} joined</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {players.length === 0 && (
          <p style={{ color: 'var(--text-secondary)' }}>Waiting for players to join with the code above…</p>
        )}
        {players.map((p) => (
          <div key={p.userId} className="card" style={{ padding: '10px 14px' }}>{p.displayName}</div>
        ))}
      </div>
      <button className="btn btn--block" onClick={onStart} disabled={busy}>Start Game</button>
      <button className="btn btn--ghost" onClick={onBack} disabled={busy}>← Back to setup</button>
      <button className="btn btn--ghost" onClick={onDelete} disabled={busy} style={{ color: 'var(--danger)' }}>
        Delete game
      </button>
    </div>
  );
}

// --- Play ---

function PlayView({
  gameId, phase, remaining, aliveCount, activeCount, arrivalsCount, notReporting, sosPlayers,
  checkpoints, runbookEntries, playerLocations, sosUserIds, deathMarkers, boundary, arrivals, entryTrips, members, busy,
  rationsEnabled, pendingRations, onOpenRations, redemptionCount, pendingRedemptions, onOpenRedemptions, mapOverlay,
  placingRally, rallyPoint, rallyDraftSet, onPlaceRally, onStartPlaceRally, onCancelRally, onConfirmEndgame,
  onBroadcast, onAckSos, onClearSos, onOpenPlayers, onEnd, onDeclareVictor, onReopenPlay, allDropsCleared, dropsCleared, dropTotal, winnerName,
}: {
  gameId: string;
  phase: string;
  remaining: number | null;
  aliveCount: number;
  activeCount: number;
  arrivalsCount: number;
  notReporting: number;
  sosPlayers: GameMember[];
  checkpoints: Checkpoint[];
  runbookEntries: RunbookEntry[];
  playerLocations: PlayerLocation[];
  /** #99: ids with an open safety alert — drawn distinctly on the map. */
  sosUserIds: Set<string>;
  deathMarkers: DeathMarker[];
  boundary?: MapBoundary | null;
  arrivals: Arrival[];
  entryTrips: EntryTrip[];
  members: GameMember[];
  busy: boolean;
  rationsEnabled: boolean;
  pendingRations: number;
  /** #106: total cards redeemed, so the button hides in a game that uses none. */
  redemptionCount: number;
  pendingRedemptions: number;
  mapOverlay?: Game['mapOverlay'] | null;
  placingRally: boolean;
  rallyPoint: { latitude: number; longitude: number } | null;
  rallyDraftSet: boolean;
  onPlaceRally: (coord: { latitude: number; longitude: number }) => void;
  onStartPlaceRally: () => void;
  onCancelRally: () => void;
  onConfirmEndgame: () => void;
  onOpenRations: () => void;
  onOpenRedemptions: () => void;
  onBroadcast: () => void;
  onAckSos: (userId: string) => void;
  onClearSos: (userId: string) => void;
  onOpenPlayers: () => void;
  onEnd: () => void;
  /** #84: declare the victor and open recovery (play/endgame → cleanup). */
  onDeclareVictor: () => void;
  /** #84: a victory called wrong — step back out of recovery (cleanup → play). */
  onReopenPlay: () => void;
  /** #84: recovery tally, derived from the marker set — see the GameScreen comment. */
  allDropsCleared: boolean;
  dropsCleared: number;
  dropTotal: number;
  winnerName: string | null;
}) {
  // #75: cap the sidebar feed; the header opens the full, filterable feed in a modal.
  const [showAllNotifs, setShowAllNotifs] = useState(false);
  // Tap a checkpoint on the live map to open its editor + runbook (#60/#80), same modal
  // SetupView uses. SetupView isn't mounted mid-game, so PlayView owns its own instance.
  const [behaviorCheckpointId, setBehaviorCheckpointId] = useState<string | null>(null);
  const behaviorCp = checkpoints.find((c) => c.id === behaviorCheckpointId) ?? null;
  return (
    <div style={{ height: '100%', display: 'flex' }}>
      <div style={{ flex: 1, position: 'relative' }}>
        <GameMap
          checkpoints={checkpoints}
          runbookEntries={runbookEntries}
          playerLocations={playerLocations}
          sosUserIds={sosUserIds}
          deathMarkers={deathMarkers}
          boundary={boundary}
          mapOverlay={mapOverlay}
          placingRally={placingRally}
          rallyPoint={rallyPoint}
          onMapClick={placingRally ? onPlaceRally : undefined}
          onCheckpointClick={placingRally ? undefined : (cp) => setBehaviorCheckpointId(cp.id)}
        />
        {(phase === 'endgame' || placingRally) && (
          <div style={{
            position: 'absolute', top: 12, left: 12, right: 12, textAlign: 'center',
            background: 'rgba(212,137,63,0.92)', color: '#000', padding: '8px 12px',
            borderRadius: 8, fontSize: 13, fontWeight: 700,
          }}>
            {placingRally
              ? (rallyDraftSet ? '🔥 Rally placed — confirm in the sidebar, or click again to move it.' : '🔥 Click the map to place the final rally point.')
              : '🔥 Final showdown — rations off, players rallying to the marked point.'}
          </div>
        )}
        {/* #84: recovery. The tally is derived from the markers — every checkpoint is
            projected into `markers` when cleanup opens, so `clearedAt` counts against the
            marker total with no extra field and no second collection. The phase only ever
            ends manually; this is the "safe to close" cue. */}
        {phase === 'cleanup' && (
          <div style={{
            position: 'absolute', top: 12, left: 12, right: 12, textAlign: 'center',
            background: allDropsCleared ? 'rgba(60,160,90,0.92)' : 'rgba(20,20,20,0.9)',
            color: allDropsCleared ? '#000' : 'var(--text)',
            border: '1px solid var(--border)',
            padding: '8px 12px', borderRadius: 8, fontSize: 13, fontWeight: 700,
          }}>
            {winnerName ? `🏆 ${winnerName} won. ` : ''}
            {allDropsCleared
              ? 'Every drop is cleared — safe to close the game.'
              : `Recovery — ${dropsCleared} of ${dropTotal} drop${dropTotal === 1 ? '' : 's'} collected. Everyone can see everyone; anyone can tick a drop off.`}
          </div>
        )}
      </div>
      <aside style={{
        width: 340, borderLeft: '1px solid var(--border)', padding: 20,
        display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto',
      }}>
        <div style={{ display: 'flex', gap: 12 }}>
          <Stat label="Remaining" value={remaining != null ? formatDuration(remaining) : '—'} danger={remaining === 0} />
          <Stat label="Alive" value={String(aliveCount)} />
          <Stat label="Active" value={String(activeCount)} />
          <Stat label="Arrivals" value={String(arrivalsCount)} />
        </div>

        {/* Safety alerts — most urgent, surfaced first. Unacked is the live, escalating
            state (#5); acknowledging stops the escalation but keeps it open until cleared. */}
        {sosPlayers.map((p) => {
          const acked = !!p.sosAckAt;
          return (
            <div key={p.userId} className="card" style={{ borderColor: acked ? 'var(--warning, #D4893F)' : 'var(--danger)', background: acked ? 'rgba(212,137,63,0.1)' : 'rgba(232,64,42,0.1)', display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 18 }}>🆘</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, color: acked ? 'var(--warning, #D4893F)' : 'var(--danger)' }}>
                  {p.displayName} {acked ? 'needs assistance (acknowledged)' : 'needs assistance'}
                </div>
              </div>
              {!acked && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => onAckSos(p.userId)}>Acknowledge</button>
              )}
              <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => onClearSos(p.userId)}>Clear</button>
            </div>
          );
        })}

        {notReporting > 0 && (
          <button
            className="card"
            onClick={onOpenPlayers}
            style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--danger)', background: 'rgba(232,64,42,0.08)', color: 'var(--danger)', fontWeight: 600 }}
          >
            ⚠ {notReporting} player{notReporting === 1 ? '' : 's'} not reporting — tap to check
          </button>
        )}

        <button className="btn" onClick={onBroadcast} disabled={busy}>📢 Broadcast to players</button>

        {rationsEnabled && (
          <button
            className="btn btn--ghost"
            onClick={onOpenRations}
            style={pendingRations > 0 ? { borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
          >
            🍽 Ration review{pendingRations > 0 ? ` (${pendingRations} pending)` : ''}
          </button>
        )}

        {/* #106: the loop rules 37-38 ran over WhatsApp. Only shown once a card exists,
            so a game that never uses vouchers or medkits never sees the button. */}
        {redemptionCount > 0 && (
          <button
            className="btn btn--ghost"
            onClick={onOpenRedemptions}
            style={pendingRedemptions > 0 ? { borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
          >
            🎟 Card redemptions{pendingRedemptions > 0 ? ` (${pendingRedemptions} pending)` : ''}
          </button>
        )}

        <button
          onClick={() => setShowAllNotifs(true)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            margin: '4px 0 0', padding: 0, background: 'none', border: 'none', cursor: 'pointer',
            color: 'inherit', width: '100%', textAlign: 'left',
          }}
          title="See all notifications, including every checkpoint arrival"
        >
          <h3 style={{ margin: 0 }}>Notifications</h3>
          {/* #83: the sidebar lists alerts only. Plain crossings live behind "See all", so
              surface the count here — otherwise the GM has no cue that any happened. */}
          <span style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 600 }}>
            See all{arrivals.length > 0 ? ` · ${arrivals.length} arrival${arrivals.length === 1 ? '' : 's'}` : ''} →
          </span>
        </button>
        <div style={{ flex: 1, minHeight: 0 }}>
          <NotificationFeed arrivals={arrivals} entryTrips={entryTrips} members={members} max={4} />
        </div>
        {/* #41: end-game controls */}
        {placingRally ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onCancelRally} disabled={busy}>Cancel</button>
            <button className="btn" style={{ flex: 1 }} onClick={onConfirmEndgame} disabled={busy || !rallyDraftSet}>Begin end-game</button>
          </div>
        ) : phase === 'play' ? (
          <button className="btn btn--secondary" onClick={onStartPlaceRally} disabled={busy}>🔥 Start End-Game</button>
        ) : null}
        {/* #84: declaring the victor no longer closes the game. Close Game stays reachable
            straight from play, so a GM who doesn't want a recovery phase never passes
            through one — and an old client that has never heard of `cleanup` isn't
            stranded. */}
        {!placingRally && (phase === 'play' || phase === 'endgame') && (
          <button className="btn btn--secondary" onClick={onDeclareVictor} disabled={busy}>
            🏆 Declare Victor &amp; Recover
          </button>
        )}
        {phase === 'cleanup' && (
          <button className="btn btn--ghost" onClick={onReopenPlay} disabled={busy}>
            ↩ Back to play
          </button>
        )}
        <button className="btn btn--danger" onClick={onEnd} disabled={busy}>
          {phase === 'cleanup' ? 'Close Game' : 'End Game'}
        </button>
      </aside>

      {showAllNotifs && (
        <Modal title="Notifications" onClose={() => setShowAllNotifs(false)}>
          <div style={{ height: 'min(70vh, 560px)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <NotificationFeed arrivals={arrivals} entryTrips={entryTrips} members={members} />
          </div>
        </Modal>
      )}
      {behaviorCp && (
        <CheckpointBehaviorModal
          gameId={gameId}
          cp={behaviorCp}
          onClose={() => setBehaviorCheckpointId(null)}
        />
      )}
    </div>
  );
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="card" style={{ flex: 1, textAlign: 'center', padding: 12 }}>
      <div style={{ fontSize: 20, fontWeight: 800, color: danger ? 'var(--danger)' : undefined }}>{value}</div>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{label}</div>
    </div>
  );
}

// --- Results ---

/** The arena of a finished game. Live positions and checkpoint arrivals are purged on the
 * `status → ended` transition (#30 privacy retention), so what survives — and what the GM
 * comes back for — is the arena itself: boundary, checkpoints + their runbook colours, the
 * end-game rally point, and where each dead tribute fell. Read-only: no rally placement, no
 * checkpoint editing on a game that's over. */
function ResultsMapView({
  checkpoints, runbookEntries, playerLocations, deathMarkers, boundary, mapOverlay, rallyPoint,
}: {
  checkpoints: Checkpoint[];
  runbookEntries: RunbookEntry[];
  playerLocations: PlayerLocation[];
  deathMarkers: DeathMarker[];
  boundary?: MapBoundary | null;
  mapOverlay?: Game['mapOverlay'] | null;
  rallyPoint: { latitude: number; longitude: number } | null;
}) {
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{
        padding: '8px 20px', borderBottom: '1px solid var(--border)',
        color: 'var(--text-secondary)', fontSize: 13,
      }}>
        Game over — boundary, checkpoints and death locations. Live player positions were cleared
        when the game ended.
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <GameMap
          checkpoints={checkpoints}
          runbookEntries={runbookEntries}
          playerLocations={playerLocations}
          deathMarkers={deathMarkers}
          boundary={boundary}
          mapOverlay={mapOverlay}
          rallyPoint={rallyPoint}
        />
      </div>
    </div>
  );
}

function ResultsView({
  totalDuration, players, winnerId, startedAtMs, endedAtMs, media, gameId, gmUid, busy, onArchive, onDelete, onDone, onViewMap, onViewReport,
}: {
  totalDuration: number | null;
  players: GameMember[];
  /** The crown stamped server-side on the game doc (#81), when the game produced one. */
  winnerId: string | null;
  startedAtMs: number | null;
  endedAtMs: number | null;
  media: Game['media'] | null | undefined;
  gameId: string;
  gmUid: string;
  busy: boolean;
  onArchive: () => void;
  /** #90: soft-delete this finished game for every member, with a 20-minute undo. */
  onDelete: () => void;
  onDone: () => void;
  onViewMap: () => void;
  /** #112: the after-action report — the zeros a results screen can't show. */
  onViewReport: () => void;
}) {
  const alive = players.filter((p) => !p.out);
  // Prefer the stamped winner; fall back to "the only one still standing" for games that
  // ended before #81 wrote the field.
  const winner = (winnerId ? players.find((p) => p.userId === winnerId) : null)
    ?? (alive.length === 1 ? alive[0] : null);
  // The crown leads the roster, then everyone who made it out alive, then the fallen.
  const ordered = [
    ...(winner ? [winner] : []),
    ...players.filter((p) => p.userId !== winner?.userId && !p.out),
    ...players.filter((p) => p.userId !== winner?.userId && p.out),
  ];
  function playerTime(p: GameMember): string {
    if (startedAtMs == null) return '—';
    const outMs = p.outAt?.toMillis?.() ?? null;
    const end = outMs ?? endedAtMs ?? Date.now();
    return formatDuration(Math.max(0, Math.floor((end - startedAtMs) / 1000)));
  }
  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 24 }}>
      <div style={{ textAlign: 'center', padding: '24px 0' }}>
        <div style={{ color: 'var(--text-secondary)', fontWeight: 800, letterSpacing: 2, fontSize: 12 }}>GAME OVER</div>
        <div style={{ fontSize: 44, fontWeight: 800 }}>{totalDuration != null ? formatDuration(totalDuration) : '—'}</div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>total game time</div>
        {winner && (
          <div style={{ marginTop: 10, fontSize: 16, fontWeight: 800, color: 'var(--primary)' }}>
            🏆 {winner.displayName} — last one standing
          </div>
        )}
      </div>

      <MediaSection media={media} gameId={gameId} gmUid={gmUid} />

      <h3>Players</h3>
      {players.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>No players took part.</p>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {ordered.map((p) => (
          <div key={p.userId} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600 }}>{winner?.userId === p.userId ? '🏆 ' : ''}{p.displayName}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {p.out && <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--danger)', border: '1px solid var(--danger)', borderRadius: 4, padding: '1px 5px' }}>OUT</span>}
              <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{playerTime(p)}</span>
            </span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
        <button className="btn" style={{ flex: 1 }} onClick={onViewMap}>🗺 Open the arena map</button>
        {/*
          #112: what the standings can't tell you — the entry that never fired, the site
          nobody reached, the run-sheet row that came and went. Day 1 lost voucher sites
          3–5, the second drop and the whole end-game, and none of it was visible anywhere.
        */}
        <button className="btn" style={{ flex: 1 }} onClick={onViewReport}>📋 After-action report</button>
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onDone}>Back to Games</button>
        <button className="btn btn--secondary" style={{ flex: 1 }} onClick={onArchive} disabled={busy}>
          Archive game
        </button>
      </div>
      {/* #90: archiving hides a finished game from your own list; deleting removes it from
          everyone's. The two sit together because the difference between them is the whole
          point, and only one is reversible — for 20 minutes. */}
      <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
        <button
          className="btn btn--ghost"
          style={{ flex: 1, color: 'var(--danger)' }}
          onClick={onDelete}
          disabled={busy}
        >
          Delete for everyone
        </button>
      </div>
    </div>
  );
}

/** #45: post-game media authoring + display on the GM results screen. */
function MediaSection({ media, gameId, gmUid }: { media: Game['media'] | null | undefined; gameId: string; gmUid: string }) {
  const [editing, setEditing] = useState(false);
  const [yt, setYt] = useState(media?.youtubeUrl ?? '');
  const [ph, setPh] = useState(media?.photosAlbumUrl ?? '');
  const [busy, setBusy] = useState(false);
  const hasVideo = !!media?.youtubeUrl;
  const hasAlbum = !!media?.photosAlbumUrl;

  async function save() {
    const youtubeUrl = normalizeYoutubeUrl(yt);
    if (youtubeUrl === null) { window.alert('Enter a valid youtube.com / youtu.be link, or leave it blank.'); return; }
    const photosAlbumUrl = normalizePhotosUrl(ph);
    if (photosAlbumUrl === null) { window.alert('Enter a valid photos.google.com / photos.app.goo.gl link, or leave it blank.'); return; }
    setBusy(true);
    try {
      if (!youtubeUrl && !photosAlbumUrl) await setGameMedia(gameId, null, gmUid);
      else await setGameMedia(gameId, { ...(youtubeUrl ? { youtubeUrl } : {}), ...(photosAlbumUrl ? { photosAlbumUrl } : {}) }, gmUid);
      setEditing(false);
    } catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '8px 0' }}>
      <strong>🎬 Recap &amp; photos</strong>
      {!editing && (
        <>
          {hasVideo && <a className="btn" href={media!.youtubeUrl} target="_blank" rel="noopener noreferrer">▶ Watch the recap</a>}
          {hasAlbum && <a className="btn btn--secondary" href={media!.photosAlbumUrl} target="_blank" rel="noopener noreferrer">🖼 View the photo album</a>}
          {!hasVideo && !hasAlbum && (
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              Add a YouTube recap and/or a Google Photos album to share with everyone (they'll be notified).
            </span>
          )}
          <button className="btn btn--ghost" onClick={() => { setYt(media?.youtubeUrl ?? ''); setPh(media?.photosAlbumUrl ?? ''); setEditing(true); }}>
            {hasVideo || hasAlbum ? 'Edit links' : 'Add links'}
          </button>
        </>
      )}
      {editing && (
        <>
          <div className="field">
            <label>YouTube recap URL</label>
            <input className="input" value={yt} onChange={(e) => setYt(e.target.value)} placeholder="https://youtu.be/…" />
          </div>
          <div className="field">
            <label>Google Photos album URL</label>
            <input className="input" value={ph} onChange={(e) => setPh(e.target.value)} placeholder="https://photos.app.goo.gl/…" />
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button className="btn btn--ghost" style={{ flex: 1 }} onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
            <button className="btn" style={{ flex: 1 }} onClick={save} disabled={busy}>Save</button>
          </div>
        </>
      )}
    </div>
  );
}

// --- Shared modals ---

function CodesModal({ playerCode, gmCode, crewCode, onClose }: { playerCode: string; gmCode: string; crewCode?: string; onClose: () => void }) {
  return (
    <Modal title="Game Codes" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        Share these codes for players and co-GMs to join.
      </p>
      <div className="card" style={{ background: 'var(--surface-elevated)' }}>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700, letterSpacing: 1 }}>PLAYER CODE</div>
        <CopyableCode code={playerCode} />
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Players join — they can't see others or checkpoints</div>
        <JoinQr code={playerCode} />
      </div>
      <div className="card" style={{ background: 'var(--surface-elevated)', borderColor: 'rgba(90,126,78,0.4)' }}>
        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700, letterSpacing: 1 }}>GM CODE</div>
        <CopyableCode code={gmCode} />
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Co-GMs join — they see everything</div>
      </div>
      {/*
        #109: the third code. On Day 1 the crew joined with the GM code, which handed each
        of them elimination, fireRunbookEntry and every trap in the game so they could run
        a voucher site. Only rendered when the game has one — games created before #109
        have no crewCode and the card would be a dead offer.
      */}
      {crewCode && (
        <div className="card" style={{ background: 'var(--surface-elevated)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700, letterSpacing: 1 }}>CREW CODE</div>
          <CopyableCode code={crewCode} />
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            Helpers join — they get the run sheet only. No map, no roster, no runbook.
          </div>
        </div>
      )}
      <button className="btn btn--ghost btn--block" onClick={onClose}>Close</button>
    </Modal>
  );
}

/**
 * #92: the player code as a scannable QR. Encodes the app's deep link
 * (`outdoorgm://join?code=…`, matching `scheme` in app.json), which `/join` reads and
 * prefills — so the phone camera does the scanning and the app never needs a reader.
 *
 * On screen only, never printed: the code is a secret (game docs are member-readable
 * precisely so codes don't leak), so it should not end up on a poster someone photographs.
 */
function JoinQr({ code }: { code: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !isJoinCode(code)) return;
    QRCode.toCanvas(el, joinDeepLink(code), {
      width: 168,
      margin: 1,
      // Fixed light-on-dark rather than themed: a scanner wants contrast, not our palette.
      color: { dark: '#000000', light: '#ffffff' },
    }).catch(() => setFailed(true));
  }, [code]);

  // Only render for something that actually looks like a game code. `LobbyView` is passed
  // `game?.playerCode ?? '…'`, so before the game doc resolves this would otherwise encode
  // the literal ellipsis — invisible to a scanner, which has no way to tell a placeholder
  // from a real code the way a human reading "…" does.
  if (failed || !isJoinCode(code)) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, marginTop: 12 }}>
      <canvas ref={canvasRef} style={{ borderRadius: 8, background: '#fff', padding: 6 }} />
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        Scan with a phone camera to join
      </span>
    </div>
  );
}

function CopyableCode({ code, big }: { code: string; big?: boolean }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  }
  return (
    <button
      onClick={copy}
      style={{
        background: 'none', border: 'none', color: 'var(--text)', cursor: 'pointer',
        display: 'flex', alignItems: 'center', justifyContent: big ? 'center' : 'space-between',
        gap: 12, width: '100%', padding: 0,
      }}
    >
      <span style={{ fontSize: big ? 36 : 28, fontWeight: 800, letterSpacing: 8 }}>{code || '…'}</span>
      <span style={{ fontSize: 13, color: copied ? 'var(--success)' : 'var(--text-secondary)' }}>
        {copied ? '✓ Copied' : 'Copy'}
      </span>
    </button>
  );
}

function PlayersModal({
  gameId, members, obligations, lastFixByUser, batteryByUser, now, phase, winnerId, onClose,
}: {
  gameId: string;
  members: GameMember[];
  /** #104: open obligations across the game, so the roster can show who is on a clock. */
  obligations: Obligation[];
  lastFixByUser: Map<string, number>;
  batteryByUser: Map<string, number>;
  now: number;
  phase: string;
  /** The crown stamped on the game doc (#81) — floats to the top of the roster. */
  winnerId: string | null;
  onClose: () => void;
}) {
  // Players and GMs are different jobs, so they get their own tab rather than one mixed list.
  const [tab, setTab] = useState<'players' | 'gms'>('players');
  const [showDistricts, setShowDistricts] = useState(false); // #116
  /**
   * #104: open obligations by player, soonest first. Only `open` ones — a satisfied or
   * cancelled row is history, and an expired one has already had its own push, so leaving
   * it on the roster forever would turn a live signal into permanent clutter.
   */
  const obligationsFor = (userId: string) =>
    obligations
      .filter((o) => o.playerId === userId && o.status === 'open')
      .sort((a, b) => (a.dueAt?.toMillis?.() ?? 0) - (b.dueAt?.toMillis?.() ?? 0));
  // A game must always keep ≥ 1 GM (#50): true when m is the only GM.
  const isLastGM = (m: GameMember) =>
    m.role === 'gm' && members.filter((x) => x.role === 'gm').length <= 1;

  async function toggleRole(m: GameMember) {
    const newRole = m.role === 'player' ? 'gm' : 'player';
    if (newRole === 'player' && isLastGM(m)) {
      window.alert(`Can't demote the last GM. Promote another player to GM first — every game needs at least one Game Master.`);
      return;
    }
    const label = newRole === 'gm' ? 'Promote to GM' : 'Demote to Player';
    if (!window.confirm(`${label}? ${m.displayName} will ${newRole === 'gm' ? 'gain GM access and see all player locations.' : 'lose GM access.'}`)) return;
    try { await updateMemberRole(gameId, m.userId, newRole); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function remove(m: GameMember) {
    if (isLastGM(m)) {
      window.alert(`Can't remove the last GM. Promote another player to GM first — every game needs at least one Game Master.`);
      return;
    }
    if (!window.confirm(`Remove ${m.displayName}? They'll be removed and their location will no longer be tracked.`)) return;
    try { await removePlayer(gameId, m.userId); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function message(m: GameMember) {
    // Targeted GM→player message (#49): a gm-message broadcast scoped to this player.
    const text = window.prompt(`Private message to ${m.displayName} (only they see it):`);
    if (text == null || !text.trim()) return;
    try { await sendBroadcast(gameId, text.trim(), m.userId); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function eliminate(m: GameMember) {
    if (!window.confirm(`Eliminate ${m.displayName}? Everyone is notified, and if they're the last one standing the survivor wins.`)) return;
    try { await eliminatePlayer(gameId, m.userId, 'gm-other'); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function revive(m: GameMember) {
    if (!window.confirm(`Bring ${m.displayName} back? If the game had already ended, it reopens.`)) return;
    try { await revivePlayer(gameId, m.userId); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  /**
   * #102: grant or revoke the spectator map without promoting anyone.
   *
   * Granting is unconfirmed — it is generous, reversible, and a confirmation on each of
   * twelve deaths is the friction that made "promote to GM" the easier path. Revoking is
   * confirmed, because it takes something back from someone already out of the game.
   */
  async function toggleSpectator(m: GameMember) {
    const off = m.spectator === true;
    if (off && !window.confirm(
      `Stop ${m.displayName} spectating? They lose the live map — unless their countdown has already elapsed, in which case they keep it.`
    )) return;
    try { await setSpectator(gameId, m.userId, !off); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function acknowledgeSos(m: GameMember) {
    try { await ackSos(gameId, m.userId); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function dismissSos(m: GameMember) {
    try { await clearSos(gameId, m.userId); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  async function setDistrict(m: GameMember) {
    const next = window.prompt(
      `District for ${m.displayName}? Tributes who share a district are paired (a trap is withheld if both arrive together). Leave blank to clear.`,
      m.district != null ? String(m.district) : ''
    );
    if (next == null) return; // cancelled
    try { await setMemberDistrict(gameId, m.userId, next); }
    catch (err) { window.alert(friendlyError(err)); }
  }
  // Tributes sharing a district sit adjacent; unassigned ('~') sort last. Numeric
  // collation keeps "2" before "10".
  const districtKey = (m: GameMember) =>
    m.district != null && String(m.district).trim() !== '' ? String(m.district).trim() : '~';
  const gms = members
    .filter((m) => m.role === 'gm')
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  // Roster order: the winner (once crowned) leads, then everyone still alive, then the
  // dead — the GM's attention belongs on the tributes still in play. District pairing and
  // name break ties inside each band.
  const players = members
    .filter((m) => m.role === 'player')
    .sort((a, b) => {
      if (winnerId && a.userId !== b.userId) {
        if (a.userId === winnerId) return -1;
        if (b.userId === winnerId) return 1;
      }
      if (!!a.out !== !!b.out) return a.out ? 1 : -1;
      const ka = districtKey(a);
      const kb = districtKey(b);
      if (ka !== kb) return ka.localeCompare(kb, undefined, { numeric: true });
      return a.displayName.localeCompare(b.displayName);
    });
  const alive = players.filter((m) => !m.out).length;
  const districtCount = new Set(players.map(districtKey).filter((k) => k !== '~')).size;
  return (
    <Modal title="Members" onClose={onClose}>
      <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)', marginBottom: -8 }}>
        {([['players', `Players (${players.length})`], ['gms', `Game Masters (${gms.length})`]] as const).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            style={{
              appearance: 'none', background: 'none', cursor: 'pointer', padding: '8px 12px',
              fontSize: 13, fontWeight: 700, marginBottom: -1,
              color: tab === key ? 'var(--primary)' : 'var(--text-secondary)',
              border: 'none', borderBottom: `2px solid ${tab === key ? 'var(--primary)' : 'transparent'}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1, fontSize: 13, color: 'var(--text-secondary)' }}>
          {tab === 'players'
            ? `${players.length} player${players.length !== 1 ? 's' : ''} · ${alive} alive${districtCount > 0 ? ` · ${districtCount} district${districtCount !== 1 ? 's' : ''}` : ''}`
            : `${gms.length} GM${gms.length !== 1 ? 's' : ''} running this game`}
        </div>
        {/* #116: twelve individual edits through a prompt is why Day 1 shipped with none. */}
        {tab === 'players' && players.length > 0 && (
          <button
            className="btn btn--ghost"
            style={{ padding: '6px 10px', fontSize: 12 }}
            onClick={() => setShowDistricts(true)}
          >
            Districts…
          </button>
        )}
      </div>
      {showDistricts && (
        <DistrictsModal
          gameId={gameId}
          players={players.map((m) => ({
            userId: m.userId, displayName: m.displayName, district: m.district,
          }))}
          onClose={() => setShowDistricts(false)}
        />
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 380, overflowY: 'auto' }}>
        {tab === 'players' && players.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>No players have joined yet.</p>}
        {tab === 'gms' && gms.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>No GMs yet.</p>}
        {(tab === 'players' ? players : gms).map((m) => {
          const isGM = m.role === 'gm';
          const isOut = !!m.out;
          const hasDistrict = m.district != null && String(m.district).trim() !== '';
          const showFix = !isGM && !isOut && phase === 'play';
          const fixMs = lastFixByUser.get(m.userId) ?? null;
          const level = showFix ? stalenessLevel(fixMs == null ? null : now - fixMs) : 'none';
          const batteryLevel = batteryByUser.get(m.userId);
          const lowBattery = showFix && isLowBattery(batteryLevel);
          return (
            <div key={m.userId} className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderColor: m.sos ? (m.sosAckAt ? 'var(--warning, #D4893F)' : 'var(--danger)') : undefined, background: m.sos ? (m.sosAckAt ? 'rgba(212,137,63,0.08)' : 'rgba(232,64,42,0.08)') : undefined }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, textDecoration: isOut ? 'line-through' : undefined, color: isOut ? 'var(--text-secondary)' : undefined }}>
                    {m.userId === winnerId ? '🏆 ' : ''}{m.displayName}
                  </span>
                  {/*
                    #102: a spectator reads as the player they are, not as a GM. That is
                    the second half of the item — before this, a promoted player showed up
                    in the GM tab and the "who is actually playing" glance stopped being
                    true, which is exactly what happened to nine of Day 1's twelve.
                  */}
                  {!isGM && m.spectator && (
                    <span
                      title="Watching the live map — granted by a GM, no console access"
                      style={{
                        fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6,
                        border: '1px solid var(--border)', color: 'var(--text-secondary)',
                      }}
                    >
                      👁 Spectating
                    </span>
                  )}
                  {!isGM && (
                    <button
                      onClick={() => setDistrict(m)}
                      title="Set district"
                      style={{
                        fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, cursor: 'pointer',
                        border: hasDistrict ? '1px solid rgba(90,126,78,0.6)' : '1px dashed var(--border)',
                        background: hasDistrict ? 'rgba(90,126,78,0.15)' : 'transparent',
                        color: hasDistrict ? undefined : 'var(--text-secondary)',
                      }}
                    >
                      {hasDistrict ? `District ${m.district}` : '+ District'}
                    </button>
                  )}
                </div>
                {/*
                  #104: "who is on a clock right now" — the question a GM had no answer to
                  outside their own memory. Rendered above the status line rather than
                  instead of it: a player can be on a deadline *and* out of bounds.
                */}
                {!isGM && !isOut && obligationsFor(m.userId).map((o) => (
                  <div
                    key={o.id}
                    style={{
                      fontSize: 12, fontWeight: 600,
                      color: (o.dueAt?.toMillis?.() ?? 0) <= now ? 'var(--danger)' : 'var(--warning, #D4893F)',
                    }}
                  >
                    ⏳ {o.kind === 'reach' ? `to ${o.checkpointName ?? 'a site'}` : `${o.requiredCount ?? 1} rations`}
                    {' · '}
                    {(o.dueAt?.toMillis?.() ?? 0) <= now
                      ? 'overdue'
                      : `${Math.ceil(((o.dueAt?.toMillis?.() ?? 0) - now) / 60000)} min left`}
                  </div>
                ))}
                {/*
                  #115: what rule 21 asked for out of band. It told players to tap "I've
                  been killed" *and* message the GMs before moving, because the button
                  captured neither who nor what was left — "leave your bag where you died…
                  that is how we know where your stuff is." The manifest is a retrieval
                  list for the #84 cleanup crew, so it is shown on the row, not buried.
                */}
                {isOut && (m.killedByName || m.deathManifest) && (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {m.killedByName && <>Killed by {m.killedByName}</>}
                    {m.killedByName && m.deathManifest && ' · '}
                    {m.deathManifest && <>🎒 {m.deathManifest}</>}
                  </div>
                )}
                {m.sos ? (
                  <div style={{ fontSize: 12, color: m.sosAckAt ? 'var(--warning, #D4893F)' : 'var(--danger)', fontWeight: 600 }}>
                    {m.sosAckAt ? '🆘 Acknowledged · stand down when resolved' : '🆘 Needs assistance'}
                  </div>
                ) : !isGM && !isOut && m.outOfBounds ? (
                  <div style={{ fontSize: 12, color: 'var(--warning, #D4893F)', fontWeight: 600 }}>🚧 Outside the play area</div>
                ) : showFix ? (
                  <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', color: level === 'stale' ? 'var(--danger)' : 'var(--text-secondary)' }}>
                    <span style={{ width: 8, height: 8, borderRadius: 4, background: stalenessColor(level), display: 'inline-block' }} />
                    {fixMs == null ? 'No signal yet' : `Last fix ${formatAgo(now - fixMs)}`}
                    {lowBattery && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, color: 'var(--danger)', background: 'rgba(232,64,42,0.12)', borderRadius: 6, padding: '1px 6px' }}>
                        🪫 {batteryLevel != null ? formatBattery(batteryLevel) : 'Low'}
                      </span>
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{m.email}</div>
                )}
              </div>
              <span style={{
                fontSize: 10, fontWeight: 800, letterSpacing: 0.5, padding: '3px 7px', borderRadius: 6,
                background: isOut ? 'rgba(232,64,42,0.2)' : isGM ? 'rgba(90,126,78,0.2)' : 'rgba(212,137,63,0.15)',
              }}>
                {isOut ? 'DEAD' : isGM ? 'GM' : 'PLAYER'}
              </span>
              {m.sos && !m.sosAckAt && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => acknowledgeSos(m)}>Acknowledge</button>
              )}
              {m.sos && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => dismissSos(m)}>Clear SOS</button>
              )}
              {!isGM && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => message(m)}>Message</button>
              )}
              {!isGM && !isOut && (
                <button className="btn btn--danger" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => eliminate(m)}>Eliminate</button>
              )}
              {/*
                #102: sight without the console. Day 1 promoted nine of twelve tributes to
                GM minutes after they died, purely so they could watch the map — which also
                handed over elimination, fireRunbookEntry, undelayed positions and the whole
                runbook. This is the control they were reaching for.
              */}
              {!isGM && isOut && (
                <button
                  className="btn btn--ghost"
                  style={{ padding: '6px 10px', fontSize: 13 }}
                  onClick={() => toggleSpectator(m)}
                >
                  {m.spectator ? 'Stop spectating' : 'Let spectate'}
                </button>
              )}
              {/* Reverse an accidental kill (#21): clears out + reopens the game if that death ended it. */}
              {!isGM && isOut && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => revive(m)}>Revive</button>
              )}
              <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => toggleRole(m)}>
                {isGM ? 'Demote' : 'Promote'}
              </button>
              {/* Hard-remove only before the game starts (#20): once in play/results, member
                  docs are delete-locked to preserve timing/death history — eliminate instead. */}
              {(phase === 'setup' || phase === 'lobby') && (
                <button className="btn btn--ghost" style={{ padding: '6px 10px', fontSize: 13 }} onClick={() => remove(m)}>
                  Remove
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button className="btn btn--ghost btn--block" onClick={onClose}>Close</button>
    </Modal>
  );
}

function BroadcastModal({
  aliveCount, onSend, onClose,
}: {
  aliveCount: number;
  onSend: (message: string) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  async function send(message: string) {
    if (!message.trim()) return;
    setBusy(true);
    try { await onSend(message.trim()); onClose(); }
    catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }
  return (
    <Modal title="Broadcast to players" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        One-way message to every player (gear drops, updates, warnings). Players can't reply.
      </p>
      <textarea
        className="input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="e.g. Gear drop at the old oak — marked with your name."
        style={{ resize: 'vertical' }}
        autoFocus
      />
      <button
        className="btn btn--ghost btn--block"
        disabled={busy}
        onClick={() => send(`${aliveCount} ${aliveCount === 1 ? 'tribute remains' : 'tributes remain'}.`)}
      >
        Send living-player count instead
      </button>
      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
        <button className="btn" style={{ flex: 1 }} onClick={() => send(text)} disabled={busy}>Send</button>
      </div>
    </Modal>
  );
}

function GmMessagesModal({
  gameId, senderName, onClose,
}: {
  gameId: string;
  senderName: string;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<Broadcast[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => subscribeGmMessages(gameId, setMessages), [gameId]);

  async function send() {
    const msg = text.trim();
    if (!msg) return;
    setBusy(true);
    try { await sendGmMessage(gameId, msg, senderName); setText(''); }
    catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="Co-GM messages" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        Private channel between Game Masters — players never see these.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflowY: 'auto', padding: '4px 0' }}>
        {messages.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', fontSize: 13, textAlign: 'center', padding: '16px 0' }}>
            No messages yet. Coordinate with your co-GMs here.
          </p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="card" style={{ padding: '8px 10px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--secondary, #5A7E4E)', marginBottom: 2 }}>
                {m.senderName ?? 'GM'} · {m.createdAt?.toDate ? m.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '…'}
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.4 }}>{m.message}</div>
            </div>
          ))
        )}
      </div>
      <textarea
        className="input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="Message your co-GMs…"
        style={{ resize: 'vertical' }}
        autoFocus
      />
      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose}>Close</button>
        <button className="btn" style={{ flex: 1 }} onClick={send} disabled={busy}>Send</button>
      </div>
    </Modal>
  );
}

function ConfigModal({
  gameId, initial, gameDateInitial, phase, onClose,
}: {
  gameId: string;
  initial: ReturnType<typeof gameConfig>;
  gameDateInitial: FsTimestamp | null;
  phase: string;
  onClose: () => void;
}) {
  // #24: once play has begun, the interval-defining fields are frozen — changing them
  // would rescramble the ration schedule (and could retroactively starve players).
  // Disabled here with a reason; the rules enforce it server-side too.
  // #41/#84/#99: this list has to match the rules' freeze exactly, or a save silently fails
  // the whole write. The rules freeze on play / endgame / cleanup; `results` is included
  // here as well because there is nothing left to configure once the game is over.
  const intervalLocked =
    phase === 'play' || phase === 'endgame' || phase === 'cleanup' || phase === 'results';
  const [duration, setDuration] = useState(String(initial.durationMinutes));
  const [gameDate, setGameDate] = useState(formatEventDate(gameDateInitial)); // 'YYYY-MM-DD' (#36)
  const [playerCount, setPlayerCount] = useState(initial.playerCountBroadcast);
  const [winner, setWinner] = useState(initial.winnerDetection);
  const [battery, setBattery] = useState(initial.batterySaver);
  const [rations, setRations] = useState(initial.rationsEnabled);
  const [rationMinutes, setRationMinutes] = useState(String(initial.rationIntervalMinutes));
  const [rationWindow, setRationWindow] = useState(String(initial.rationWindowMinutes));
  const [uniqueCards, setUniqueCards] = useState(initial.enforceUniqueRationCards);
  const [autoStarve, setAutoStarve] = useState(initial.starvationMode === 'auto'); // #11
  const [tripInterval, setTripInterval] = useState(String(initial.tripIntervalMinutes ?? 2)); // #67
  // #99: dead-player spectator map. Frozen at Start alongside the interval trio — a GM who
  // could shorten the delay mid-game could hand one particular player the live map the
  // moment they died, which is exactly what the delay exists to prevent.
  const [spectator, setSpectator] = useState(initial.spectatorMapEnabled === true);
  const [spectatorDelay, setSpectatorDelay] = useState(String(initial.spectatorDelayMinutes ?? 2));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function save() {
    // #63: validate + show inline reasons instead of silently clamping.
    const minutes = Math.round(Number(duration));
    const rationMins = Math.round(Number(rationMinutes));
    const rationWindowMins = Math.round(Number(rationWindow));
    const tripMins = Math.round(Number(tripInterval));
    const errs = validateGameConfig({
      durationMinutes: minutes,
      rationsEnabled: rations,
      rationIntervalMinutes: rationMins,
      rationWindowMinutes: rationWindowMins,
      tripIntervalMinutes: tripMins,
    });
    if (Object.keys(errs).length > 0) { setErrors(errs); return; }
    setErrors({});
    setBusy(true);
    try {
      await updateGameConfig(gameId, {
        gameDate: parseEventDate(gameDate), // valid date or null to clear (#36)
        config: {
          durationMinutes: minutes,
          playerCountBroadcast: playerCount,
          winnerDetection: winner,
          batterySaver: battery,
          rationsEnabled: rations,
          rationIntervalMinutes: rationMins,
          rationWindowMinutes: rationWindowMins,
          enforceUniqueRationCards: uniqueCards,
          starvationMode: autoStarve ? 'auto' : 'gm-confirmed',
          tripIntervalMinutes: tripMins,
          // #99: sent only while unlocked. Once play starts the rules reject a change to
          // either key, so writing the same value back would fail the whole save.
          ...(intervalLocked
            ? {}
            : {
                spectatorMapEnabled: spectator,
                spectatorDelayMinutes: Math.max(0, Math.round(Number(spectatorDelay)) || 0),
              }),
        },
      });
      onClose();
    } catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  return (
    <Modal title="Game settings" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        Tune the rules for this game. Defaults match the base game.
      </p>
      <div className="field">
        <label>Game length (minutes)</label>
        <input className="input" type="number" value={duration} disabled={intervalLocked} onChange={(e) => setDuration(e.target.value)} />
        {errors.durationMinutes
          ? <span style={{ fontSize: 12, color: 'var(--danger)' }}>{errors.durationMinutes}</span>
          : intervalLocked
            ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Locked during play — it defines the ration schedule.</span>
            : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>210 = 3.5 hours</span>}
      </div>
      <div className="field">
        <label>Event date (optional)</label>
        <input className="input" type="date" value={gameDate} onChange={(e) => setGameDate(e.target.value)} />
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          The day you're running this game. Sorts it in My Games; leave blank to use the created date.
        </span>
      </div>
      <div className="field">
        <label>Checkpoint re-trigger interval (minutes)</label>
        <input className="input" type="number" value={tripInterval} onChange={(e) => setTripInterval(e.target.value)} />
        {errors.tripIntervalMinutes && (
          <span style={{ fontSize: 12, color: 'var(--danger)' }}>{errors.tripIntervalMinutes}</span>
        )}
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          While a player lingers on a checkpoint, its runbook events are re-checked this often so a
          newly-live event still triggers. Each event triggers a player at most once.
        </span>
      </div>
      <Toggle label="Auto player-count updates" checked={playerCount} onChange={setPlayerCount} />
      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
        On Start, auto-schedules a “N tributes remain” push at every ration interval — no run-sheet rows to add by hand.
      </span>
      <Toggle label="Declare a winner" checked={winner} onChange={setWinner} />
      <Toggle label="Battery saver" checked={battery} onChange={setBattery} />

      {/* #99: dead players spectate */}
      <div className="field" style={{ gap: 4 }}>
        <Toggle
          label="Dead players see the arena map"
          checked={spectator}
          onChange={intervalLocked ? () => {} : setSpectator}
        />
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          {intervalLocked
            ? 'Locked once the game starts — otherwise it could be switched on to help one particular player.'
            : 'A player who is out gets a read-only view: the play area, every checkpoint, and the living players. They can then be sent to deploy a drop, help with cleanup, or answer a safety alert. Tell your players before you start.'}
        </span>
      </div>
      {spectator && (
        <div className="field">
          <label>Delay before it opens (minutes)</label>
          <input
            className="input"
            type="number"
            value={spectatorDelay}
            disabled={intervalLocked}
            onChange={(e) => setSpectatorDelay(e.target.value)}
          />
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Counts from the moment the death was recorded. The delay matters: right after a
            kill, the person who just died is standing next to whoever killed them.
          </span>
        </div>
      )}

      <Toggle label="Ration check" checked={rations} onChange={setRations} />
      {rations && (
        <>
          <div className="field">
            <label>Ration interval (minutes)</label>
            <input className="input" type="number" value={rationMinutes} disabled={intervalLocked} onChange={(e) => setRationMinutes(e.target.value)} />
            {errors.rationIntervalMinutes
              ? <span style={{ fontSize: 12, color: 'var(--danger)' }}>{errors.rationIntervalMinutes}</span>
              : intervalLocked
                ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Locked during play — it defines the ration schedule.</span>
                : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>How often players must submit a ration card</span>}
          </div>
          <div className="field">
            <label>Open window (minutes)</label>
            <input className="input" type="number" value={rationWindow} onChange={(e) => setRationWindow(e.target.value)} />
            {errors.rationWindowMinutes
              ? <span style={{ fontSize: 12, color: 'var(--danger)' }}>{errors.rationWindowMinutes}</span>
              : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  How long the card window stays open before each interval ends — players are alerted when
                  it opens. Must not exceed the interval length.
                </span>}
          </div>
          <Toggle label="Unique ration cards" checked={uniqueCards} onChange={setUniqueCards} />
          <div className="field" style={{ gap: 4 }}>
            <Toggle label="Auto-eliminate on missed ration" checked={autoStarve} onChange={setAutoStarve} />
            <span style={{ fontSize: 12, color: autoStarve ? 'var(--danger)' : 'var(--text-muted)' }}>
              {autoStarve
                ? '⚠ Players who miss a ration window are eliminated automatically at the interval boundary — no GM confirmation.'
                : 'Off: you eliminate missed players by hand from the Players list (recommended until the photo loop is field-proven).'}
            </span>
          </div>
        </>
      )}
      <div style={{ display: 'flex', gap: 12 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
        <button className="btn" style={{ flex: 1 }} onClick={save} disabled={busy}>Save</button>
      </div>
    </Modal>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '6px 0' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

// --- Ration review (GM-only; web mirrors the mobile review screen) ---

function RationsModal({
  gameId, rations, members, items, currentIndex, totalWindows, windowOpen, enforceUnique, onClose,
}: {
  gameId: string;
  rations: RationSubmission[];
  members: GameMember[];
  /** #105: the card registry, so a submitted number can be checked against what was printed. */
  items: GameItem[];
  currentIndex: number | null;
  totalWindows: number | null;
  /** #66: true only while the eat-window is actually open — before then nobody is "late". */
  windowOpen: boolean;
  enforceUnique: boolean;
  onClose: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);

  // Card numbers in use (valid or pending) → the uniqueness flag (Rule 6).
  const cardCounts = new Map<string, number>();
  for (const r of rations) {
    const c = r.cardNumber?.trim();
    if (c && r.status !== 'rejected') cardCounts.set(c, (cardCounts.get(c) ?? 0) + 1);
  }

  const rank = (s: RationSubmission['status']) => (s === 'pending' ? 0 : s === 'rejected' ? 1 : 2);
  const ordered = [...rations].sort(
    (a, b) =>
      rank(a.status) - rank(b.status) ||
      (b.submittedAt?.toMillis?.() ?? 0) - (a.submittedAt?.toMillis?.() ?? 0)
  );

  const fed = new Set(
    rations
      .filter((r) => currentIndex != null && r.intervalIndex === currentIndex && r.status !== 'rejected')
      .map((r) => r.playerId)
  );
  // #66: only flag "not eaten" once the eat-window is actually open — before then no one is late.
  const notEaten =
    currentIndex == null || !windowOpen
      ? []
      : members.filter((m) => m.role === 'player' && !m.out && !fed.has(m.userId));

  const pendingCount = rations.filter((r) => r.status === 'pending').length;

  async function review(r: RationSubmission, status: 'valid' | 'rejected') {
    setBusyId(r.id);
    try {
      await reviewRation(gameId, r.id, status);
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal title="Ration review" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        {pendingCount > 0 ? `${pendingCount} awaiting review` : 'All caught up'}
        {currentIndex != null ? ` · window ${currentIndex + 1}/${totalWindows ?? '—'}` : ''}
        {currentIndex != null && !windowOpen ? ' · window not open yet' : ''}
      </p>

      {notEaten.length > 0 && (
        <div className="card" style={{ borderColor: 'var(--danger)', background: 'rgba(192,57,43,0.1)' }}>
          <div style={{ color: 'var(--danger)', fontWeight: 700, fontSize: 14 }}>
            Not eaten this window ({notEaten.length})
          </div>
          <div style={{ fontSize: 13, marginTop: 4 }}>{notEaten.map((m) => m.displayName).join(', ')}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
            Eliminate from the Players list if they miss the window (starvation).
          </div>
        </div>
      )}

      {ordered.length === 0 && <p style={{ color: 'var(--text-secondary)' }}>No ration cards submitted yet.</p>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {ordered.map((r) => {
          const dup =
            enforceUnique &&
            !!r.cardNumber?.trim() &&
            (cardCounts.get(r.cardNumber.trim()) ?? 0) > 1 &&
            r.status !== 'rejected';
          // #105: what the registry knows about this number. Null when the GM never
          // imported one, so an unregistered game shows no flags at all.
          const check = r.status === 'rejected'
            ? null
            : checkCard('ration', r.cardNumber, r.playerId, items);
          return (
            <div key={r.id} className="card" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <img
                src={r.photoUrl}
                onClick={() => setLightbox(r.photoUrl)}
                style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', cursor: 'pointer', flexShrink: 0 }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{r.playerName}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Window {r.intervalIndex + 1}
                  {r.cardNumber ? ` · card #${r.cardNumber}` : ''}
                </div>
                {dup && <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>⚠ Card number reused</div>}
                {check?.unregistered && (
                  <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                    ⚠ No card with that number was registered
                  </div>
                )}
                {check?.spent && (
                  <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                    ⚠ That card is already spent
                  </div>
                )}
                {/* Not an accusation: bags get looted, and #105 tracks the initial
                    distribution rather than possession. The GM decides. */}
                {check?.assignedElsewhere && (
                  <div style={{ color: 'var(--warning, #D4893F)', fontSize: 12, fontWeight: 600 }}>
                    Issued to {check.assignedElsewhere}
                  </div>
                )}
                {r.status === 'valid' && <div style={{ color: 'var(--success)', fontSize: 12, fontWeight: 600 }}>✓ Accepted</div>}
                {r.status === 'rejected' && <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>✕ Rejected</div>}
              </div>
              {r.status === 'pending' && (
                <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                  <button className="btn btn--ghost" style={{ padding: '6px 10px' }} disabled={busyId === r.id} onClick={() => review(r, 'rejected')}>Reject</button>
                  <button className="btn" style={{ padding: '6px 10px' }} disabled={busyId === r.id} onClick={() => review(r, 'valid')}>Accept</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', display: 'grid', placeItems: 'center', zIndex: 60, cursor: 'zoom-out', padding: 16 }}
        >
          {/* Size to the viewport, not the grid area: a percentage max-* here would resolve against
              a content-sized track (cyclic), so browsers drop it and the photo renders full-res. */}
          <img
            src={lightbox}
            alt="Ration card"
            style={{
              maxWidth: '92vw', maxHeight: '92vh', width: 'auto', height: 'auto',
              objectFit: 'contain', display: 'block',
            }}
          />
        </div>
      )}
    </Modal>
  );
}
