import { useState, useEffect, useMemo, useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, Modal,
  Alert, ScrollView, TextInput, FlatList, Switch, ActivityIndicator, KeyboardAvoidingView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, useIsFocused } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import * as Location from 'expo-location';
import { useGame } from '@/context/GameContext';
import { useAuth } from '@/context/AuthContext';
import { GameMap } from '@/components/GameMap';
import { AlertFeed } from '@/components/AlertFeed';
import { Button } from '@/components/ui/Button';
import { Colors } from '@/constants/colors';
import { onForegroundMessage } from '@/services/notificationService';
import { doc, onSnapshot } from '@react-native-firebase/firestore';
import { db } from '@/services/firebase';
import { Collections } from '@/services/firebase';
import { endGame, startCleanup, reopenPlay, openLobby, reopenSetup, startGame, startEndgame, ENDGAME_RALLY_ID, updateGameConfig, deleteGame, setGameArchived, setGameMedia, resetPracticeGame, addCheckpoint, addRunbookEntry, sendBroadcast, sendGmMessage, subscribeGmMessages, gameConfig, parseEventDate, formatEventDate } from '@/services/gameService';
import { PostGameMedia } from '@/components/PostGameMedia';
import { isJoinCode, joinDeepLink } from '@/common/joinCode';
import { QrCode } from '@/components/QrCode';
import { friendlyError } from '@/services/errorUtils';
import { validateGameConfig } from '@/common/gameConfigValidation';
import { startGamePreflight } from '@/common/startPreflight';
import { isInertEntry } from '@/common/runbook';
import { useElapsed, useRemaining, formatDuration } from '@/hooks/useElapsed';
import { useNow } from '@/hooks/useNow';
import { STALE_MS, unaccountedPlayers, unaccountedReasonText } from '@/services/locationStatus';
import type { Checkpoint, GameMember, Broadcast, Game, GameSecrets } from '@/types';

type Tab = 'map' | 'alerts';

const PHASE_LABEL: Record<string, string> = {
  setup: 'SETUP',
  lobby: 'LOBBY',
  play: 'IN PLAY',
  endgame: 'END-GAME',
  results: 'RESULTS',
};

export default function GMGameScreen() {
  const { gameId } = useLocalSearchParams<{ gameId: string }>();
  const { game, phase, checkpoints, runbookEntries, members, playerLocations, arrivals, entryTrips, rations, markers, loadGame, clearGame } = useGame();
  const { user } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('map');
  const [showCodes, setShowCodes] = useState(false);
  const [secrets, setSecrets] = useState<GameSecrets | null>(null);
  const gmCode = secrets?.gmCode ?? game?.gmCode;
  const [showRules, setShowRules] = useState(false);
  const [rulesText, setRulesText] = useState('');
  const [showBroadcast, setShowBroadcast] = useState(false);
  const [broadcastText, setBroadcastText] = useState('');
  // Co-GM messaging (#40): GM↔GM-only broadcasts.
  const [showGmMessages, setShowGmMessages] = useState(false);
  const [gmMessages, setGmMessages] = useState<Broadcast[]>([]);
  const [gmMsgText, setGmMsgText] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [cfgDuration, setCfgDuration] = useState('');
  const [cfgGameDate, setCfgGameDate] = useState(''); // 'YYYY-MM-DD' event date (#36)
  const [cfgPlayerCount, setCfgPlayerCount] = useState(true);
  const [cfgWinner, setCfgWinner] = useState(true);
  const [cfgBattery, setCfgBattery] = useState(true);
  const [cfgRations, setCfgRations] = useState(true);
  const [cfgRationInterval, setCfgRationInterval] = useState('');
  const [cfgRationWindow, setCfgRationWindow] = useState('');
  const [cfgUniqueCards, setCfgUniqueCards] = useState(true);
  const [cfgAutoStarve, setCfgAutoStarve] = useState(false); // #11: starvationMode === 'auto'
  const [cfgErrors, setCfgErrors] = useState<Record<string, string>>({});
  const [newAlertCount, setNewAlertCount] = useState(0);
  const [lastSeenArrivals, setLastSeenArrivals] = useState(0);
  const [copiedCode, setCopiedCode] = useState<'player' | 'gm' | null>(null);
  const [busy, setBusy] = useState(false);
  const [showReadiness, setShowReadiness] = useState(false); // #43 practice readiness
  // Post-game map: a finished game keeps its arena (boundary, checkpoints, where players
  // died), so the GM can walk back over it in `results` instead of being locked to the recap.
  const [resultsMap, setResultsMap] = useState(false);
  // #41 end-game: tap-to-place rally flow + the live rally point (from the marker doc).
  const [placingRally, setPlacingRally] = useState(false);
  const [rallyDraft, setRallyDraft] = useState<{ latitude: number; longitude: number } | null>(null);
  const [rally, setRally] = useState<{ latitude: number; longitude: number } | null>(null);
  const prevArrivalsRef = useRef(0);

  const elapsed = useElapsed(game?.startedAt, game?.endedAt);
  const remaining = useRemaining(game?.startedAt, gameConfig(game).durationMinutes, game?.endedAt);

  useEffect(() => {
    if (gameId) loadGame(gameId, 'gm');
    return () => clearGame();
  }, [gameId]);

  // Opening the same game twice (a double-tap in My Games) stacks two of these screens, and
  // leaving the top one clears the shared context under this one. Load it again.
  const isFocused = useIsFocused();
  const loaded = !!game && game.id === gameId;
  useEffect(() => {
    if (isFocused && gameId && !loaded) loadGame(gameId, 'gm');
  }, [isFocused, gameId, loaded, loadGame]);

  // Warm the GM's location before they open the Play Area editor (#16): with no
  // boundary set yet, resolve a fix now so the map opens centered on them instantly
  // instead of spinning while it waits on GPS after the tap. Best-effort — the
  // boundary screen still resolves location itself; this just primes the OS cache.
  useEffect(() => {
    if (phase !== 'setup' || game?.boundary) return;
    let cancelled = false;
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled || status !== 'granted') return;
        await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      } catch {
        /* location unavailable — boundary editor will handle it */
      }
    })();
    return () => { cancelled = true; };
  }, [phase, game?.boundary]);

  // Haptic feedback + unseen badge on new ALERTS (#83).
  //
  // This counted `arrivals.length`, so it incremented — and buzzed — for crossings that
  // never pushed anything, which is exactly the noise #83 removed from the push path. It
  // now counts `entryTrips`: what actually fired. The badge then means "there is something
  // here that alerted you", which is the only reading that makes it worth glancing at.
  useEffect(() => {
    if (entryTrips.length > prevArrivalsRef.current) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    }
    prevArrivalsRef.current = entryTrips.length;

    if (tab === 'alerts') {
      setLastSeenArrivals(entryTrips.length);
      setNewAlertCount(0);
    } else {
      setNewAlertCount(Math.max(0, entryTrips.length - lastSeenArrivals));
    }
  }, [entryTrips.length, tab]);

  useEffect(() => {
    return onForegroundMessage(() => {});
  }, []);

  // The GM code lives apart from the game doc, which every player can read.
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(doc(db, Collections.GAME_SECRETS, gameId),
        (snap) => setSecrets((snap.data() as GameSecrets | undefined) ?? null),
        (err: Error) => console.error('[GMGame] join codes listener error', err)
      );
  }, [gameId]);

  // #41: track the live end-game rally point so the GM map shows it (survives reload).
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(doc(db, Collections.GAMES, gameId, Collections.MARKERS, ENDGAME_RALLY_ID), 
        (snap) => {
          const d = snap.data();
          setRally(
            d && typeof d.latitude === 'number' && typeof d.longitude === 'number'
              ? { latitude: d.latitude, longitude: d.longitude }
              : null
          );
        },
        (err: Error) => console.error('[GMGame] rally listener error', err)
      );
  }, [gameId]);

  function confirmStartEndgame() {
    if (!gameId || !rallyDraft) return;
    Alert.alert(
      'Begin the final showdown?',
      'Rations turn off and every player is rallied to the point you placed. Tracking, alerts, and checkpoints keep running. You can still End Game from here.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Begin end-game',
          onPress: () =>
            runPhaseAction(async () => {
              await startEndgame(gameId, rallyDraft);
              setPlacingRally(false);
              setRallyDraft(null);
            }),
        },
      ]
    );
  }

  async function handleCopyCode(code: string, type: 'player' | 'gm') {
    try {
      await Clipboard.setStringAsync(code);
      setCopiedCode(type);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      Alert.alert('Could not copy', 'Please copy the code manually.');
    }
  }

  /**
   * Tapping a checkpoint on the GM map opens its editor instead of a read-only dialog:
   * one tap from the map to the checkpoint's config, its runbook entries, and the fire
   * button for GM-prompted ones. Authoring new entries still lives on the web dashboard.
   */
  function handleCheckpointPress(checkpoint: Checkpoint) {
    router.push(`/(app)/gm/${gameId}/checkpoint/${checkpoint.id}`);
  }

  async function runPhaseAction(fn: () => Promise<void>) {
    if (!gameId) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      Alert.alert('Error', friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function confirmStart() {
    // Full Start-Game preflight (#23): hard-block the four preconditions that make a game
    // unplayable (no boundary, no checkpoints, no players, no GM able to receive alerts),
    // then keep the #16 unlocated-players advisory as a confirm-past warning.
    const roster = members.filter((m) => m.role === 'player');
    const located = roster.filter((p) => playerLocations.some((l) => l.userId === p.userId)).length;
    const gmHasToken = members.some((m) => m.role === 'gm' && !!m.fcmToken);
    const { blockers, warnings } = startGamePreflight({
      hasBoundary: !!game?.boundary,
      checkpointCount: checkpoints.length,
      checkpoints, // 2026-09-06: powers the too-close-checkpoints advisory
      playerCount: roster.length,
      gmHasToken,
      inertEntries: runbookEntries.filter(isInertEntry),
      unlocatedPlayerCount: roster.length - located,
    });

    if (blockers.length > 0) {
      Alert.alert(
        'Can’t start yet',
        `Resolve these before starting:\n\n${blockers.map((b) => `• ${b}`).join('\n')}`,
        [{ text: 'OK' }]
      );
      return;
    }

    const message =
      warnings.length > 0
        ? `${warnings.join('\n\n')}\n\nStart anyway?`
        : 'Players will see their timer begin. You can end the game at any time.';
    Alert.alert('Start the game?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Start', onPress: () => runPhaseAction(() => startGame(gameId!)) },
    ]);
  }

  // #43 practice game: a one-tap "drop test checkpoint here" at the GM's current GPS,
  // wired with a demo runbook entry so the real geofence/event/push path fires off-venue.
  function handleDropTestCheckpoint() {
    if (!gameId) return;
    runPhaseAction(async () => {
      // `maxAge` matters: an unbounded last-known fix can be hours old and miles away
      // (the GM's kitchen table), which would silently drop the "test checkpoint HERE"
      // marker somewhere they can't walk to. Fall back to a live fix instead.
      let pos = await Location.getLastKnownPositionAsync({ maxAge: 30000 });
      if (!pos) pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      if (!pos) { Alert.alert('No location', 'Could not get your current location. Try again outside.'); return; }
      const n = checkpoints.filter((c) => c.test).length + 1;
      const cp = await addCheckpoint(gameId, {
        name: `Test checkpoint ${n}`,
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        radius: 50, // generous so a confirmed crossing is easy on foot
        visibility: 'shown',
        test: true,
      });
      await addRunbookEntry(gameId, {
        checkpointId: cp.id,
        name: 'Test event',
        priority: 0,
        trigger: 'always-on',
        effect: { kind: 'notify', message: '✅ Test checkpoint reached — geofence, event, and push all work.', audience: 'crossing-player' },
      });
      Alert.alert('Test checkpoint dropped', 'Walk into it to verify the geofence, event, and push end-to-end.');
    });
  }

  function handleResetPractice() {
    if (!gameId) return;
    Alert.alert(
      'Reset practice game?',
      'Clears all locations, arrivals, rations, and event history, revives every player, and drops the game back to the lobby so you can run it again. Setup (boundary, checkpoints, runbook) is kept.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reset', style: 'destructive', onPress: () => runPhaseAction(() => resetPracticeGame(gameId)) },
      ]
    );
  }

  /**
   * #84: declare the victor and open recovery — the stop between "someone won" and "the
   * game is closed". Deliberately does NOT run the unaccounted-player check: cleanup is
   * precisely the phase in which you find out somebody never came back, so blocking its
   * *start* on people being unaccounted-for would withhold the tool for the problem. The
   * check stays on Close Game.
   */
  function handleStartCleanup() {
    Alert.alert(
      'Declare the victor?',
      'The winner is announced now, and the game moves to recovery: everyone can see everyone on the map, every checkpoint becomes visible so people can navigate to the drops, and anyone can mark a drop collected. Tracking and safety alerts keep running. Nobody is pushed — people who have gone home stay gone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Declare & recover', onPress: () => runPhaseAction(() => startCleanup(gameId!)) },
      ]
    );
  }

  /** #84: a victory called wrong. The one sanctioned reversal out of recovery. */
  function handleReopenPlay() {
    Alert.alert(
      'Back to play?',
      'Use this if the victory was called wrong. The winner is un-declared and play resumes. Note that checkpoints revealed for recovery stay visible — players who have seen the map cannot unsee it.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Resume play', onPress: () => runPhaseAction(() => reopenPlay(gameId!)) },
      ]
    );
  }

  function handleEndGame() {
    // #43: a practice game ends instantly (no unaccounted block / confirm) — it's a
    // disposable rehearsal and auto-deletes on end.
    if (game?.practice) {
      runPhaseAction(() => endGame(gameId!));
      return;
    }
    // Block End Game while a player is unaccounted-for (#6): an open unacked SOS, or no
    // fresh fix. Hard override only — the GM can still end, but must confirm past the
    // warning so a game isn't closed with someone possibly in trouble.
    const nowMs = Date.now();
    const fixes = new Map<string, number>();
    for (const loc of playerLocations) {
      const ms = loc.updatedAt?.toMillis?.();
      if (ms) fixes.set(loc.userId, ms);
    }
    const unaccounted = unaccountedPlayers(members, fixes, nowMs);

    if (unaccounted.length > 0) {
      const lines = unaccounted
        .map((p) => `• ${p.displayName} — ${unaccountedReasonText(p, nowMs, fixes)}`)
        .join('\n');
      Alert.alert(
        `${unaccounted.length} player${unaccounted.length === 1 ? '' : 's'} unaccounted-for`,
        `These players have an open safety alert or no recent location:\n\n${lines}\n\nCheck on them before ending. End anyway?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'End anyway',
            style: 'destructive',
            onPress: () => runPhaseAction(() => endGame(gameId!)),
          },
        ]
      );
      return;
    }

    Alert.alert(
      'End Game?',
      'This stops play for everyone and shows results.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'End Game',
          style: 'destructive',
          onPress: () => runPhaseAction(() => endGame(gameId!)),
        },
      ]
    );
  }

  function handleDeleteGame() {
    Alert.alert(
      `Delete "${game?.name ?? 'this game'}"?`,
      'This permanently removes the game, its checkpoints, and all members for everyone. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => runPhaseAction(async () => {
            await deleteGame(gameId!);
            router.replace('/(app)/games');
          }),
        },
      ]
    );
  }

  function handleArchiveGame() {
    if (!user) return;
    runPhaseAction(async () => {
      await setGameArchived(gameId!, user.uid, true);
      router.replace('/(app)/games');
    });
  }

  function openRulesEditor() {
    setRulesText(game?.rules ?? '');
    setShowRules(true);
  }

  async function saveRules() {
    await runPhaseAction(() => updateGameConfig(gameId!, { rules: rulesText.trim() }));
    setShowRules(false);
  }

  function openConfigEditor() {
    const cfg = gameConfig(game);
    setCfgDuration(String(cfg.durationMinutes));
    setCfgGameDate(formatEventDate(game?.gameDate));
    setCfgPlayerCount(cfg.playerCountBroadcast);
    setCfgWinner(cfg.winnerDetection);
    setCfgBattery(cfg.batterySaver);
    setCfgRations(cfg.rationsEnabled);
    setCfgRationInterval(String(cfg.rationIntervalMinutes));
    setCfgRationWindow(String(cfg.rationWindowMinutes));
    setCfgUniqueCards(cfg.enforceUniqueRationCards);
    setCfgAutoStarve(cfg.starvationMode === 'auto');
    setCfgErrors({});
    setShowConfig(true);
  }

  async function saveConfig() {
    // #63: validate + show inline reasons instead of silently clamping.
    const minutes = Math.round(Number(cfgDuration));
    const rationMins = Math.round(Number(cfgRationInterval));
    const rationWindowMins = Math.round(Number(cfgRationWindow));
    const errs = validateGameConfig({
      durationMinutes: minutes,
      rationsEnabled: cfgRations,
      rationIntervalMinutes: rationMins,
      rationWindowMinutes: rationWindowMins,
      // The mobile config screen doesn't edit the trip interval — keep the saved value
      // (resolved here) so it never fails validation for a field the GM can't see.
      tripIntervalMinutes: gameConfig(game).tripIntervalMinutes ?? 2,
    });
    if (Object.keys(errs).length > 0) { setCfgErrors(errs); return; }
    setCfgErrors({});
    await runPhaseAction(() =>
      updateGameConfig(gameId!, {
        // Event date (#36): a parsed timestamp when valid, else null to clear it.
        gameDate: parseEventDate(cfgGameDate),
        config: {
          durationMinutes: minutes,
          playerCountBroadcast: cfgPlayerCount,
          winnerDetection: cfgWinner,
          batterySaver: cfgBattery,
          rationsEnabled: cfgRations,
          rationIntervalMinutes: rationMins,
          rationWindowMinutes: rationWindowMins,
          enforceUniqueRationCards: cfgUniqueCards,
          starvationMode: cfgAutoStarve ? 'auto' : 'gm-confirmed',
        },
      })
    );
    setShowConfig(false);
  }

  async function sendBroadcastMessage() {
    const text = broadcastText.trim();
    if (!text) return;
    await runPhaseAction(() => sendBroadcast(gameId!, text));
    setBroadcastText('');
    setShowBroadcast(false);
  }

  // Subscribe to co-GM messages (#40) only while the modal is open — no need for a
  // background listener (the GM screen already holds several).
  useEffect(() => {
    if (!gameId || !showGmMessages) return;
    return subscribeGmMessages(gameId, setGmMessages);
  }, [gameId, showGmMessages]);

  async function sendGmMsg() {
    const text = gmMsgText.trim();
    if (!text || !gameId) return;
    const senderName = members.find((m) => m.userId === user?.uid)?.displayName ?? 'GM';
    setGmMsgText('');
    try {
      await sendGmMessage(gameId, text, senderName);
    } catch (err) {
      Alert.alert('Error', friendlyError(err));
    }
  }

  // Quick action: push the current living-player count to everyone (Rule 24).
  async function broadcastPlayerCount() {
    const living = members.filter((m) => m.role === 'player' && !m.out).length;
    await runPhaseAction(() =>
      sendBroadcast(gameId!, `${living} ${living === 1 ? 'tribute remains' : 'tributes remain'}.`)
    );
  }

  const players = members.filter((m) => m.role === 'player');
  const pendingRations = rations.filter((r) => r.status === 'pending').length;
  // #24: once play has begun, the interval-defining fields (game length + ration interval)
  // are frozen — editing them rescrambles the ration schedule. Disabled with a reason here;
  // the rules enforce it server-side too.
  const intervalLocked =
    phase === 'play' || phase === 'endgame' || phase === 'cleanup' || phase === 'results';
  // Players we already have a location fix for (lobby readiness, #16). Used to show the
  // GM "N/N located" so they can wait to start until everyone is on the map.
  const locatedIds = new Set(playerLocations.map((l) => l.userId));

  // Players who have silently dropped off the map (no fix, or none in 2 min). Since
  // Outdoor GM replaces Pingo as the only tracker, the GM must see this immediately.
  const now = useNow(10000);
  const lastFixByUser = new Map<string, number>();
  for (const loc of playerLocations) {
    const ms = loc.updatedAt?.toMillis?.();
    if (ms) lastFixByUser.set(loc.userId, ms);
  }
  const notReporting = players.filter((p) => {
    if (p.out) return false;
    const ms = lastFixByUser.get(p.userId);
    return ms == null || now - ms >= STALE_MS;
  }).length;

  // #94/#99: dead players keep uploading now, so the map has to decide what to draw.
  //
  //  - **Normally, hide them.** A dozen extra pins that no longer play the game just make
  //    the living harder to pick out, and readability is the point of a live map.
  //  - **Unless they have an open safety alert** — which is exactly the case the lifted
  //    tracking gate was FOR. Withholding the pin for the one person who called for help
  //    would defeat #94 entirely.
  //  - **Or unless we're in `cleanup`** (#84), where "everyone sees everyone" is the whole
  //    phase: the recovery job is finding people and props in the dark.
  const sosUserIds = useMemo(
    () => new Set(members.filter((m) => m.sos).map((m) => m.userId)),
    [members]
  );
  // #84: recovery progress. Every checkpoint is projected into `markers` when cleanup
  // opens, so the marker set IS the drop list and `clearedAt` is the tally — no extra
  // field, and no second collection. The phase only ever ends manually; this is the
  // "every drop is cleared" cue the GM needs to know they *can* end it.
  const dropTotal = markers.filter((m) => m.checkpointId !== ENDGAME_RALLY_ID).length;
  const dropsCleared = markers.filter(
    (m) => m.checkpointId !== ENDGAME_RALLY_ID && m.clearedAt
  ).length;
  const allDropsCleared = dropTotal > 0 && dropsCleared === dropTotal;

  const drawnLocations = useMemo(() => {
    if (phase === 'cleanup') return playerLocations;
    const hidden = new Set(
      members.filter((m) => m.out && !m.sos).map((m) => m.userId)
    );
    return playerLocations.filter((l) => !hidden.has(l.userId));
  }, [playerLocations, members, phase]);

  // `gamePhase(null)` is 'setup', so without this a running game that hasn't loaded yet
  // renders as an unopened one, "Delete game" included.
  if (!loaded) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.replace('/(app)/games')}>
            <Ionicons name="arrow-back" size={24} color={Colors.text} />
          </TouchableOpacity>
        </View>
        <ActivityIndicator style={{ flex: 1 }} size="large" color={Colors.primary} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.replace('/(app)/games')}>
          <Ionicons name="arrow-back" size={24} color={Colors.text} />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.gameName} numberOfLines={1}>{game?.name ?? '…'}</Text>
          <View style={styles.phaseRow}>
            <Text style={styles.gmBadge}>GAME MASTER</Text>
            <View style={styles.phasePill}>
              <Text style={styles.phasePillText}>{PHASE_LABEL[phase]}</Text>
            </View>
            {game?.practice && (
              <View style={styles.practicePill}>
                <Text style={styles.practicePillText}>PRACTICE</Text>
              </View>
            )}
          </View>
        </View>
        <View style={styles.headerActions}>
          {game?.isTest && (
            <TouchableOpacity onPress={() => router.push(`/(app)/gm/${gameId}/test`)} style={styles.headerBtn}>
              <Ionicons name="flask-outline" size={22} color={Colors.primary} />
            </TouchableOpacity>
          )}
          {/* #84: broadcast stays available through recovery — "leave the north drops,
              we'll get them tomorrow" is exactly the kind of thing a GM needs to say. */}
          {(phase === 'lobby' || phase === 'play' || phase === 'endgame' || phase === 'cleanup') && (
            <TouchableOpacity onPress={() => setShowBroadcast(true)} style={styles.headerBtn}>
              <Ionicons name="megaphone-outline" size={22} color={Colors.text} />
            </TouchableOpacity>
          )}
          {/* Co-GM messages (#40) */}
          <TouchableOpacity onPress={() => setShowGmMessages(true)} style={styles.headerBtn}>
            <Ionicons name="chatbubbles-outline" size={22} color={Colors.text} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setShowCodes(true)} style={styles.headerBtn}>
            <Ionicons name="qr-code-outline" size={22} color={Colors.text} />
          </TouchableOpacity>
          {phase === 'play' && gameConfig(game).rationsEnabled && (
            <TouchableOpacity onPress={() => router.push(`/(app)/gm/${gameId}/rations`)} style={styles.headerBtn}>
              <Ionicons name="restaurant-outline" size={22} color={Colors.text} />
              {pendingRations > 0 && (
                <View style={styles.headerBadge}>
                  <Text style={styles.badgeText}>{pendingRations}</Text>
                </View>
              )}
            </TouchableOpacity>
          )}
          {/* #98b: read-only runbook for GMs working from a phone. */}
          {phase !== 'results' && (
            <TouchableOpacity onPress={() => router.push(`/(app)/gm/${gameId}/runbook`)} style={styles.headerBtn}>
              <Ionicons name="book-outline" size={22} color={Colors.text} />
            </TouchableOpacity>
          )}
          {phase !== 'results' ? (
            <TouchableOpacity onPress={() => router.push(`/(app)/gm/${gameId}/runsheet`)} style={styles.headerBtn}>
              <Ionicons name="time-outline" size={22} color={Colors.text} />
            </TouchableOpacity>
          ) : (
            // Post-game: swap between the recap and the arena map.
            <TouchableOpacity onPress={() => setResultsMap((v) => !v)} style={styles.headerBtn}>
              <Ionicons
                name={resultsMap ? 'list-outline' : 'map-outline'}
                size={22}
                color={Colors.primary}
              />
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => router.push(`/(app)/gm/${gameId}/players`)} style={styles.headerBtn}>
            <Ionicons name="people-outline" size={22} color={Colors.text} />
          </TouchableOpacity>
        </View>
      </View>

      {/* #43 practice toolbar — quick rehearsal controls, hidden once the game ends. */}
      {game?.practice && phase !== 'results' && (
        <View style={styles.practiceStrip}>
          {(phase === 'play' || phase === 'endgame') && (
            <TouchableOpacity style={styles.practiceAction} onPress={handleDropTestCheckpoint} disabled={busy}>
              <Ionicons name="add-circle-outline" size={16} color={Colors.primary} />
              <Text style={styles.practiceActionText}>Test checkpoint</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.practiceAction} onPress={() => setShowReadiness(true)}>
            <Ionicons name="checkmark-done-outline" size={16} color={Colors.primary} />
            <Text style={styles.practiceActionText}>Readiness</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.practiceAction} onPress={handleResetPractice} disabled={busy}>
            <Ionicons name="refresh-outline" size={16} color={Colors.primary} />
            <Text style={styles.practiceActionText}>Reset</Text>
          </TouchableOpacity>
        </View>
      )}

      {phase === 'setup' && (
        <SetupView
          gameId={gameId!}
          boundarySet={!!game?.boundary}
          checkpointCount={checkpoints.length}
          placedCount={checkpoints.filter((c) => c.placedAt).length}
          rulesSet={!!game?.rules?.trim()}
          durationMinutes={gameConfig(game).durationMinutes}
          onEditRules={openRulesEditor}
          onEditSettings={openConfigEditor}
          onContinue={() => runPhaseAction(() => openLobby(gameId!))}
          onDelete={handleDeleteGame}
          busy={busy}
        />
      )}

      {phase === 'lobby' && (
        <LobbyView
          players={players}
          locatedIds={locatedIds}
          playerCode={game?.playerCode ?? '…'}
          onCopyCode={() => handleCopyCode(game?.playerCode ?? '', 'player')}
          copied={copiedCode === 'player'}
          onStart={confirmStart}
          onBack={() => runPhaseAction(() => reopenSetup(gameId!))}
          onDelete={handleDeleteGame}
          busy={busy}
        />
      )}

      {(phase === 'play' || phase === 'endgame' || phase === 'cleanup') && (
        <>
          {/* #84: recovery banner — the victor is declared, the arena is lit, and the
              job now is getting every prop and every person back. */}
          {phase === 'cleanup' && (
            <View style={styles.cleanupBanner}>
              <Ionicons name={allDropsCleared ? 'checkmark-circle' : 'basket-outline'} size={18} color={allDropsCleared ? Colors.success : Colors.primary} />
              <Text style={styles.endgameBannerText}>
                {game?.winnerName ? `${game.winnerName} won. ` : ''}
                Recovery — {allDropsCleared
                  ? 'every drop is cleared. Safe to close.'
                  : `${dropsCleared} of ${dropTotal} drop${dropTotal === 1 ? '' : 's'} collected.`}
              </Text>
            </View>
          )}
          {/* #41: end-game banner — the showdown is on. */}
          {phase === 'endgame' && (
            <View style={styles.endgameBanner}>
              <Ionicons name="flame" size={18} color={Colors.primary} />
              <Text style={styles.endgameBannerText}>
                Final showdown — rations off, players rallying to the marked point.
              </Text>
            </View>
          )}
          {/* #41: rally-placement prompt while the GM is choosing the convergence point. */}
          {placingRally && (
            <View style={styles.endgameBanner}>
              <Ionicons name="location" size={18} color={Colors.primary} />
              <Text style={styles.endgameBannerText}>
                {rallyDraft ? 'Rally point placed — confirm below, or tap again to move it.' : 'Tap the map to place the final rally point.'}
              </Text>
            </View>
          )}
          {/* Stats bar */}
          <View style={styles.statsBar}>
            <View style={styles.stat}>
              <Text style={[styles.statValue, remaining === 0 && styles.statValueDanger]}>
                {remaining != null ? formatDuration(remaining) : '—'}
              </Text>
              <Text style={styles.statLabel}>Remaining</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{players.filter((p) => !p.out).length}</Text>
              <Text style={styles.statLabel}>Alive</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{playerLocations.length}</Text>
              <Text style={styles.statLabel}>Active</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{arrivals.length}</Text>
              <Text style={styles.statLabel}>Arrivals</Text>
            </View>
          </View>

          {/* Tab bar */}
          <View style={styles.tabBar}>
            <TouchableOpacity style={[styles.tab, tab === 'map' && styles.activeTab]} onPress={() => setTab('map')}>
              <Ionicons name="map" size={18} color={tab === 'map' ? Colors.primary : Colors.textSecondary} />
              <Text style={[styles.tabText, tab === 'map' && styles.activeTabText]}>Map</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.tab, tab === 'alerts' && styles.activeTab]} onPress={() => setTab('alerts')}>
              <Ionicons name="notifications" size={18} color={tab === 'alerts' ? Colors.primary : Colors.textSecondary} />
              <Text style={[styles.tabText, tab === 'alerts' && styles.activeTabText]}>Alerts</Text>
              {newAlertCount > 0 && (
                <View style={styles.badge}><Text style={styles.badgeText}>{newAlertCount}</Text></View>
              )}
            </TouchableOpacity>
          </View>

          {notReporting > 0 && (
            <TouchableOpacity
              style={styles.staleChip}
              onPress={() => router.push(`/(app)/gm/${gameId}/players`)}
            >
              <Ionicons name="warning-outline" size={16} color={Colors.danger} />
              <Text style={styles.staleChipText}>
                {notReporting} player{notReporting === 1 ? '' : 's'} not reporting — tap to check
              </Text>
            </TouchableOpacity>
          )}

          <View style={styles.content}>
            {tab === 'map' ? (
              <GameMap
                checkpoints={checkpoints}
                playerLocations={drawnLocations}
                sosUserIds={sosUserIds}
                boundary={game?.boundary}
                deathMarkers={members
                  .filter((m) => m.out && m.deathLocation)
                  .map((m) => ({
                    userId: m.userId,
                    displayName: m.displayName,
                    latitude: m.deathLocation!.latitude,
                    longitude: m.deathLocation!.longitude,
                  }))}
                rallyPoint={placingRally ? rallyDraft : rally}
                mapOverlay={game?.mapOverlay}
                onMapPress={placingRally ? setRallyDraft : undefined}
                onCheckpointPress={placingRally ? undefined : handleCheckpointPress}
              />
            ) : (
              <View style={styles.alertContainer}><AlertFeed arrivals={arrivals} entryTrips={entryTrips} /></View>
            )}
          </View>

          <View style={styles.footer}>
            {placingRally ? (
              <View style={styles.endgameActions}>
                <Button
                  title="Cancel"
                  onPress={() => { setPlacingRally(false); setRallyDraft(null); }}
                  variant="ghost"
                  fullWidth={false}
                  style={{ flex: 1 }}
                />
                <Button
                  title="Begin end-game"
                  onPress={confirmStartEndgame}
                  loading={busy}
                  disabled={!rallyDraft}
                  fullWidth={false}
                  style={{ flex: 1 }}
                />
              </View>
            ) : (
              <>
                {phase === 'play' && (
                  <TouchableOpacity
                    onPress={() => { setTab('map'); setPlacingRally(true); setRallyDraft(null); }}
                    style={styles.endgameBtn}
                    disabled={busy}
                  >
                    <Ionicons name="flame-outline" size={16} color={Colors.primary} />
                    <Text style={styles.endgameBtnText}>Start End-Game</Text>
                  </TouchableOpacity>
                )}
                {/* #84: the new middle step. Declaring the victor no longer closes the
                    game — Close Game (below) still does, and is still reachable straight
                    from play for a GM who doesn't want a recovery phase. */}
                {(phase === 'play' || phase === 'endgame') && (
                  <TouchableOpacity onPress={handleStartCleanup} style={styles.endgameBtn} disabled={busy}>
                    <Ionicons name="trophy-outline" size={16} color={Colors.primary} />
                    <Text style={styles.endgameBtnText}>Declare Victor</Text>
                  </TouchableOpacity>
                )}
                {phase === 'cleanup' && (
                  <TouchableOpacity onPress={handleReopenPlay} style={styles.endgameBtn} disabled={busy}>
                    <Ionicons name="arrow-undo-outline" size={16} color={Colors.primary} />
                    <Text style={styles.endgameBtnText}>Back to Play</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={handleEndGame} style={styles.endBtn} disabled={busy}>
                  <Text style={styles.endBtnText}>
                    {phase === 'cleanup' ? 'Close Game' : 'End Game'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </>
      )}

      {/* Post-game arena map. Live positions and checkpoint arrivals are purged when a
          game ends (#30 privacy retention), so this shows the *arena*: the boundary, every
          checkpoint, the end-game rally point, and where each dead tribute fell. */}
      {phase === 'results' && resultsMap && (
        <>
          <View style={styles.postGameNote}>
            <Ionicons name="information-circle-outline" size={16} color={Colors.textSecondary} />
            <Text style={styles.postGameNoteText}>
              Game over — boundary, checkpoints and death locations. Live player positions were
              cleared when the game ended.
            </Text>
          </View>
          <View style={styles.content}>
            <GameMap
              checkpoints={checkpoints}
              playerLocations={drawnLocations}
                sosUserIds={sosUserIds}
              boundary={game?.boundary}
              deathMarkers={members
                .filter((m) => m.out && m.deathLocation)
                .map((m) => ({
                  userId: m.userId,
                  displayName: m.displayName,
                  latitude: m.deathLocation!.latitude,
                  longitude: m.deathLocation!.longitude,
                }))}
              rallyPoint={rally}
              mapOverlay={game?.mapOverlay}
              onCheckpointPress={handleCheckpointPress}
            />
          </View>
          <View style={styles.footer}>
            <Button title="Back to results" onPress={() => setResultsMap(false)} variant="secondary" />
          </View>
        </>
      )}

      {phase === 'results' && !resultsMap && (
        <ResultsView
          totalDuration={elapsed}
          players={players}
          startedAtMs={game?.startedAt?.toMillis?.() ?? null}
          endedAtMs={game?.endedAt?.toMillis?.() ?? null}
          media={game?.media}
          onSaveMedia={(m) => runPhaseAction(() => setGameMedia(gameId!, m, user!.uid))}
          onDone={() => router.replace('/(app)/games')}
          onArchive={handleArchiveGame}
          onViewMap={() => setResultsMap(true)}
          busy={busy}
        />
      )}

      {/* Codes modal */}
      <Modal visible={showCodes} transparent animationType="slide" onRequestClose={() => setShowCodes(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Game Codes</Text>
            <Text style={styles.modalSub}>Share these codes for players and co-GMs to join.</Text>

            <View style={styles.codeBlock}>
              <Text style={styles.codeLabel}>PLAYER CODE</Text>
              <View style={styles.codeRow}>
                <Text style={styles.codeValue}>{game?.playerCode ?? '…'}</Text>
                <TouchableOpacity onPress={() => handleCopyCode(game?.playerCode ?? '', 'player')} style={styles.copyBtn}>
                  <Ionicons name={copiedCode === 'player' ? 'checkmark' : 'copy-outline'} size={20}
                    color={copiedCode === 'player' ? Colors.success : Colors.textSecondary} />
                </TouchableOpacity>
              </View>
              <Text style={styles.codeDesc}>Players join — they cannot see others or checkpoints</Text>
              {/* #92: the QR on the GM's *phone*, which is the half that was left
                  outstanding — the web dashboard has had one since 2026-09-06, but a GM
                  standing in a car park with twelve people has a phone, not a laptop.
                  Rendered from `common/qr.ts` as plain Views, so no native module is added
                  to the iOS pod configuration. Screen only: a printed code is a secret
                  left lying around photographable. */}
              {isJoinCode(game?.playerCode) && (
                <View style={styles.qrWrap}>
                  <QrCode value={joinDeepLink(game!.playerCode)} size={196} />
                  <Text style={styles.codeDesc}>
                    Point a phone camera at this — it opens the app with the code filled in.
                  </Text>
                </View>
              )}
            </View>

            <View style={[styles.codeBlock, styles.gmCodeBlock]}>
              <Text style={styles.codeLabel}>GM CODE</Text>
              <View style={styles.codeRow}>
                <Text style={styles.codeValue}>{gmCode ?? '…'}</Text>
                <TouchableOpacity onPress={() => handleCopyCode(gmCode ?? '', 'gm')} style={styles.copyBtn}>
                  <Ionicons name={copiedCode === 'gm' ? 'checkmark' : 'copy-outline'} size={20}
                    color={copiedCode === 'gm' ? Colors.success : Colors.textSecondary} />
                </TouchableOpacity>
              </View>
              <Text style={styles.codeDesc}>Co-GMs join — they see everything</Text>
            </View>

            <TouchableOpacity onPress={() => setShowCodes(false)} style={styles.closeBtn}>
              <Text style={styles.closeBtnText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Rules editor modal */}
      <Modal visible={showRules} transparent animationType="slide" onRequestClose={() => setShowRules(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Game Rules</Text>
            <Text style={styles.modalSub}>Players see these in their tutorial before the game starts.</Text>
            <TextInput
              style={styles.rulesInput}
              value={rulesText}
              onChangeText={setRulesText}
              placeholder="e.g. Stay inside the boundary. First to all checkpoints wins. No vehicles."
              placeholderTextColor={Colors.textMuted}
              multiline
              textAlignVertical="top"
            />
            <View style={styles.modalActions}>
              <Button title="Cancel" onPress={() => setShowRules(false)} variant="ghost" fullWidth={false} style={{ flex: 1 }} />
              <Button title="Save" onPress={saveRules} loading={busy} fullWidth={false} style={{ flex: 1 }} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Broadcast composer modal */}
      <Modal visible={showBroadcast} transparent animationType="slide" onRequestClose={() => setShowBroadcast(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Broadcast to players</Text>
            <Text style={styles.modalSub}>
              One-way message to every player (gear drops, updates, warnings). Players can't reply.
            </Text>
            <TextInput
              style={styles.rulesInput}
              value={broadcastText}
              onChangeText={setBroadcastText}
              placeholder="e.g. Gear drop at the old oak — marked with your name."
              placeholderTextColor={Colors.textMuted}
              multiline
              textAlignVertical="top"
            />
            <TouchableOpacity onPress={broadcastPlayerCount} style={styles.quickAction} disabled={busy}>
              <Ionicons name="people-outline" size={18} color={Colors.primary} />
              <Text style={styles.quickActionText}>Send living-player count instead</Text>
            </TouchableOpacity>
            <View style={styles.modalActions}>
              <Button title="Cancel" onPress={() => setShowBroadcast(false)} variant="ghost" fullWidth={false} style={{ flex: 1 }} />
              <Button title="Send" onPress={sendBroadcastMessage} loading={busy} fullWidth={false} style={{ flex: 1 }} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Co-GM messages modal (#40) — GM↔GM only, never shown to players */}
      <Modal visible={showGmMessages} transparent animationType="slide" onRequestClose={() => setShowGmMessages(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Co-GM messages</Text>
            <Text style={styles.modalSub}>
              Private channel between Game Masters — players never see these.
            </Text>
            <FlatList
              data={gmMessages}
              keyExtractor={(item) => item.id}
              style={styles.gmMsgList}
              contentContainerStyle={{ gap: 8, paddingVertical: 4 }}
              inverted
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.gmMsgEmpty}>No messages yet. Coordinate with your co-GMs here.</Text>
              }
              renderItem={({ item }) => (
                <View style={styles.gmMsgItem}>
                  <Text style={styles.gmMsgMeta}>
                    {item.senderName ?? 'GM'} · {item.createdAt?.toDate ? item.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '…'}
                  </Text>
                  <Text style={styles.gmMsgText}>{item.message}</Text>
                </View>
              )}
            />
            <TextInput
              style={styles.gmMsgInput}
              value={gmMsgText}
              onChangeText={setGmMsgText}
              placeholder="Message your co-GMs…"
              placeholderTextColor={Colors.textMuted}
              multiline
              textAlignVertical="top"
            />
            <View style={styles.modalActions}>
              <Button title="Close" onPress={() => setShowGmMessages(false)} variant="ghost" fullWidth={false} style={{ flex: 1 }} />
              <Button title="Send" onPress={sendGmMsg} fullWidth={false} style={{ flex: 1 }} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Game settings modal */}
      <Modal visible={showConfig} transparent animationType="slide" onRequestClose={() => setShowConfig(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Game settings</Text>
            <Text style={styles.modalSub}>Tune the rules for this game. Defaults match the base game.</Text>

            <Text style={styles.codeLabel}>GAME LENGTH (MINUTES)</Text>
            <TextInput
              style={[styles.durationInput, intervalLocked && styles.inputDisabled]}
              value={cfgDuration}
              onChangeText={setCfgDuration}
              editable={!intervalLocked}
              keyboardType="number-pad"
              placeholder="210"
              placeholderTextColor={Colors.textMuted}
            />
            {cfgErrors.durationMinutes
              ? <Text style={styles.settingError}>{cfgErrors.durationMinutes}</Text>
              : intervalLocked
                ? <Text style={styles.settingHint}>Locked during play — it defines the ration schedule.</Text>
                : <Text style={styles.settingHint}>210 = 3.5 hours</Text>}

            <Text style={styles.codeLabel}>EVENT DATE (OPTIONAL)</Text>
            <TextInput
              style={styles.durationInput}
              value={cfgGameDate}
              onChangeText={setCfgGameDate}
              placeholder="YYYY-MM-DD"
              placeholderTextColor={Colors.textMuted}
              autoCapitalize="none"
            />
            <Text style={styles.settingHint}>
              The day you're running this game. Sorts it in My Games; leave blank to use the
              created date.
            </Text>

            <ConfigToggle
              label="Auto player-count updates"
              hint="On Start, auto-schedules a “N tributes remain” push at every ration interval — no run-sheet rows to add by hand"
              value={cfgPlayerCount}
              onValueChange={setCfgPlayerCount}
            />
            <ConfigToggle
              label="Declare a winner"
              hint="Announce the survivor when one player remains"
              value={cfgWinner}
              onValueChange={setCfgWinner}
            />
            <ConfigToggle
              label="Battery saver"
              hint="Coarser GPS cadence when players are still"
              value={cfgBattery}
              onValueChange={setCfgBattery}
            />
            <ConfigToggle
              label="Ration check"
              hint="Players photograph a ration card each window to avoid starving"
              value={cfgRations}
              onValueChange={setCfgRations}
            />
            {cfgRations && (
              <>
                <Text style={styles.codeLabel}>RATION INTERVAL (MINUTES)</Text>
                <TextInput
                  style={[styles.durationInput, intervalLocked && styles.inputDisabled]}
                  value={cfgRationInterval}
                  onChangeText={setCfgRationInterval}
                  editable={!intervalLocked}
                  keyboardType="number-pad"
                  placeholder="30"
                  placeholderTextColor={Colors.textMuted}
                />
                {cfgErrors.rationIntervalMinutes
                  ? <Text style={styles.settingError}>{cfgErrors.rationIntervalMinutes}</Text>
                  : intervalLocked
                    ? <Text style={styles.settingHint}>Locked during play — it defines the ration schedule.</Text>
                    : <Text style={styles.settingHint}>How often players must submit a ration card</Text>}
                <Text style={styles.codeLabel}>OPEN WINDOW (MINUTES)</Text>
                <TextInput
                  style={styles.durationInput}
                  value={cfgRationWindow}
                  onChangeText={setCfgRationWindow}
                  keyboardType="number-pad"
                  placeholder="10"
                  placeholderTextColor={Colors.textMuted}
                />
                {cfgErrors.rationWindowMinutes
                  ? <Text style={styles.settingError}>{cfgErrors.rationWindowMinutes}</Text>
                  : <Text style={styles.settingHint}>
                      How long the card window stays open before each interval ends. Players are alerted
                      when it opens; the panel is hidden until then. Must not exceed the interval length.
                    </Text>}
                <ConfigToggle
                  label="Unique ration cards"
                  hint="Flag a card number that's been used before so you can reject it"
                  value={cfgUniqueCards}
                  onValueChange={setCfgUniqueCards}
                />
                <ConfigToggle
                  label="Auto-eliminate on missed ration"
                  hint={
                    cfgAutoStarve
                      ? '⚠ Players who miss a window are eliminated automatically at the interval boundary — no confirmation.'
                      : 'Off: you eliminate missed players by hand from the Players list.'
                  }
                  value={cfgAutoStarve}
                  onValueChange={setCfgAutoStarve}
                />
              </>
            )}

            <View style={styles.modalActions}>
              <Button title="Cancel" onPress={() => setShowConfig(false)} variant="ghost" fullWidth={false} style={{ flex: 1 }} />
              <Button title="Save" onPress={saveConfig} loading={busy} fullWidth={false} style={{ flex: 1 }} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* #43 Practice readiness — derived GM-side check before a rehearsal run */}
      <Modal visible={showReadiness} transparent animationType="slide" onRequestClose={() => setShowReadiness(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Readiness</Text>
            <Text style={styles.modalSub}>
              A pre-run check: who's joined, on the map with a fresh fix, and able to receive pushes.
            </Text>
            {players.length === 0 ? (
              <Text style={styles.lobbyEmpty}>No players have joined yet.</Text>
            ) : (
              players.map((p) => {
                const located = locatedIds.has(p.userId);
                const fixMs = lastFixByUser.get(p.userId);
                const fresh = fixMs != null && now - fixMs < STALE_MS;
                const canPush = !!p.fcmToken;
                return (
                  <View key={p.userId} style={styles.readyRow}>
                    <Text style={styles.readyName}>{p.displayName}</Text>
                    <View style={styles.readyFlags}>
                      <Ionicons name={located ? 'location' : 'location-outline'} size={16} color={located ? Colors.success : Colors.textMuted} />
                      <Ionicons name={fresh ? 'pulse' : 'pulse-outline'} size={16} color={fresh ? Colors.success : Colors.danger} />
                      <Ionicons name={canPush ? 'notifications' : 'notifications-off-outline'} size={16} color={canPush ? Colors.success : Colors.danger} />
                    </View>
                  </View>
                );
              })
            )}
            <Text style={styles.readyLegend}>📍 on map · 〰 fresh fix · 🔔 push-ready</Text>
            <Button title="Close" onPress={() => setShowReadiness(false)} variant="ghost" />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function ConfigToggle({
  label, hint, value, onValueChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}) {
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.toggleLabel}>{label}</Text>
        <Text style={styles.toggleHint}>{hint}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: Colors.border, true: Colors.primary }}
        thumbColor={Colors.white}
      />
    </View>
  );
}

// --- Phase sub-views ---

function SetupView({
  gameId, boundarySet, checkpointCount, placedCount, rulesSet, durationMinutes, onEditRules, onEditSettings, onContinue, onDelete, busy,
}: {
  gameId: string;
  boundarySet: boolean;
  checkpointCount: number;
  /** #110: how many sites have been confirmed on the ground. */
  placedCount: number;
  rulesSet: boolean;
  durationMinutes: number;
  onEditRules: () => void;
  onEditSettings: () => void;
  onContinue: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const router = useRouter();
  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.setupBody}>
        <Text style={styles.sectionIntro}>
          Set up your game. When you're ready, open it so players can join.
        </Text>

        <ChecklistRow
          icon="scan-outline"
          title="Set the boundary"
          sub={boundarySet ? 'Boundary set — tap to adjust' : 'Frame the play area on the map'}
          done={boundarySet}
          onPress={() => router.push(`/(app)/gm/${gameId}/boundary`)}
        />
        <ChecklistRow
          icon="location-outline"
          title="Manage checkpoints"
          sub={
            checkpointCount > 0
              ? `${checkpointCount} checkpoint${checkpointCount === 1 ? '' : 's'} — tap to edit`
              : 'Long-press the map to drop checkpoints'
          }
          done={checkpointCount > 0}
          onPress={() => router.push(`/(app)/gm/${gameId}/checkpoints`)}
        />
        {/*
          #110: the workbook's "prep drops" and "Re-check all sponsorship drops" rows, both
          still unchecked at game time. Only offered once there is something to walk to.
        */}
        {checkpointCount > 0 && (
          <ChecklistRow
            icon="pin-outline"
            title="Walk the sites"
            sub={
              placedCount === checkpointCount
                ? `All ${checkpointCount} confirmed on the ground`
                : `${placedCount} of ${checkpointCount} confirmed — record where you actually stood`
            }
            done={placedCount === checkpointCount}
            onPress={() => router.push(`/(app)/gm/${gameId}/placement`)}
          />
        )}
        <ChecklistRow
          icon="document-text-outline"
          title="Rules"
          sub={rulesSet ? 'Rules written' : 'None yet — optional'}
          done={rulesSet}
          onPress={onEditRules}
        />
        <ChecklistRow
          icon="settings-outline"
          title="Game settings"
          sub={`${(durationMinutes / 60).toFixed(1).replace(/\.0$/, '')}h game · tap to adjust`}
          done={false}
          onPress={onEditSettings}
        />
      </ScrollView>
      <View style={styles.footer}>
        <Button title="Open to Players" onPress={onContinue} loading={busy} />
        <TouchableOpacity onPress={onDelete} style={styles.linkBtn} disabled={busy}>
          <Text style={styles.deleteLinkText}>Delete game</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function ChecklistRow({
  icon, title, sub, done, onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  sub: string;
  done: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity style={styles.checkRow} onPress={onPress} activeOpacity={0.8}>
      <View style={styles.checkIcon}>
        <Ionicons name={icon} size={22} color={Colors.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.checkTitle}>{title}</Text>
        <Text style={styles.checkSub}>{sub}</Text>
      </View>
      <Ionicons
        name={done ? 'checkmark-circle' : 'chevron-forward'}
        size={done ? 22 : 20}
        color={done ? Colors.success : Colors.textMuted}
      />
    </TouchableOpacity>
  );
}

function LobbyView({
  players, locatedIds, playerCode, onCopyCode, copied, onStart, onBack, onDelete, busy,
}: {
  players: GameMember[];
  locatedIds: Set<string>;
  playerCode: string;
  onCopyCode: () => void;
  copied: boolean;
  onStart: () => void;
  onBack: () => void;
  onDelete: () => void;
  busy: boolean;
}) {
  const locatedCount = players.filter((p) => locatedIds.has(p.userId)).length;
  return (
    <View style={styles.flex}>
      <View style={styles.lobbyCodeCard}>
        <Text style={styles.codeLabel}>PLAYER CODE</Text>
        <TouchableOpacity style={styles.codeRow} onPress={onCopyCode} activeOpacity={0.7}>
          <Text style={styles.codeValue}>{playerCode}</Text>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={22} color={copied ? Colors.success : Colors.textSecondary} />
        </TouchableOpacity>
        {/* #92: the lobby is where the code actually gets used — a GM standing in a car
            park holding their phone out to twelve arriving players. The web dashboard has
            had this since 2026-09-06; a laptop is not what's in that GM's hand. */}
        {isJoinCode(playerCode) && (
          <View style={styles.qrWrap}>
            <QrCode value={joinDeepLink(playerCode)} size={180} />
            <Text style={styles.codeDesc}>Or scan this with a phone camera.</Text>
          </View>
        )}
      </View>

      <View style={styles.lobbyHeadingRow}>
        <Text style={styles.lobbyHeading}>
          {players.length} player{players.length === 1 ? '' : 's'} joined
        </Text>
        {players.length > 0 && (
          <Text style={[styles.lobbyReady, locatedCount === players.length && styles.lobbyReadyAll]}>
            {locatedCount}/{players.length} on the map
          </Text>
        )}
      </View>
      <FlatList
        data={players}
        keyExtractor={(p) => p.userId}
        contentContainerStyle={styles.lobbyList}
        renderItem={({ item }) => {
          const located = locatedIds.has(item.userId);
          return (
            <View style={styles.lobbyRow}>
              <Ionicons name="person-circle-outline" size={26} color={Colors.playerDot} />
              <Text style={styles.lobbyName}>{item.displayName}</Text>
              <View style={styles.lobbyStatus}>
                <View style={[styles.statusDot, located ? styles.activeDot : styles.inactiveDot]} />
                <Text style={[styles.lobbyStatusText, located && { color: Colors.success }]}>
                  {located ? 'On map' : 'Locating…'}
                </Text>
              </View>
            </View>
          );
        }}
        ListEmptyComponent={
          <Text style={styles.lobbyEmpty}>Waiting for players to join with the code above…</Text>
        }
      />

      <View style={styles.footer}>
        <Button title="Start Game" onPress={onStart} loading={busy} />
        <TouchableOpacity onPress={onBack} style={styles.linkBtn} disabled={busy}>
          <Text style={styles.linkBtnText}>← Back to setup</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={onDelete} style={styles.linkBtn} disabled={busy}>
          <Text style={styles.deleteLinkText}>Delete game</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function ResultsView({
  totalDuration, players, startedAtMs, endedAtMs, media, onSaveMedia, onDone, onArchive, onViewMap, busy,
}: {
  totalDuration: number | null;
  players: GameMember[];
  startedAtMs: number | null;
  endedAtMs: number | null;
  media: Game['media'] | null | undefined;
  onSaveMedia: (media: { youtubeUrl?: string; photosAlbumUrl?: string } | null) => Promise<void>;
  onDone: () => void;
  onArchive: () => void;
  onViewMap: () => void;
  busy: boolean;
}) {
  const alive = players.filter((p) => !p.out);
  const winner = alive.length === 1 ? alive[0] : null;
  function playerTime(p: GameMember): string {
    if (startedAtMs == null) return '—';
    const outMs = p.outAt?.toMillis?.() ?? null;
    const end = outMs ?? endedAtMs ?? Date.now();
    // formatDuration expects seconds; convert from the millisecond timestamps.
    return formatDuration(Math.max(0, Math.floor((end - startedAtMs) / 1000)));
  }

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.setupBody}>
        <View style={styles.resultHero}>
          <Ionicons name={winner ? 'trophy' : 'flag'} size={40} color={Colors.primary} />
          <Text style={styles.resultHeroLabel}>GAME OVER</Text>
          <Text style={styles.resultHeroTime}>
            {totalDuration != null ? formatDuration(totalDuration) : '—'}
          </Text>
          <Text style={styles.resultHeroSub}>total game time</Text>
          {winner && (
            <Text style={{ marginTop: 8, fontSize: 15, fontWeight: '800', color: Colors.primary }}>
              🏆 {winner.displayName} — last one standing
            </Text>
          )}
        </View>

        <View style={{ marginBottom: 16 }}>
          <PostGameMedia media={media} editable onSave={onSaveMedia} />
        </View>

        <Text style={styles.lobbyHeading}>Players</Text>
        {players.map((p) => (
          <View key={p.userId} style={styles.resultRow}>
            <Text style={styles.resultName}>{winner?.userId === p.userId ? '🏆 ' : ''}{p.displayName}</Text>
            <View style={styles.resultRight}>
              {p.out && <Text style={styles.outTag}>OUT</Text>}
              <Text style={styles.resultTime}>{playerTime(p)}</Text>
            </View>
          </View>
        ))}
        {players.length === 0 && <Text style={styles.lobbyEmpty}>No players took part.</Text>}
      </ScrollView>
      <View style={styles.footer}>
        <Button title="Open the arena map" onPress={onViewMap} variant="secondary" style={{ marginBottom: 12 }} />
        <Button title="Back to My Games" onPress={onDone} />
        <TouchableOpacity onPress={onArchive} style={styles.linkBtn} disabled={busy}>
          <Text style={styles.linkBtnText}>Archive game (hide from My Games)</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  flex: { flex: 1 },
  // Wraps: up to eight actions don't fit beside the name, so they take their own row.
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    columnGap: 12,
    rowGap: 8,
  },
  headerCenter: { flex: 1, minWidth: '70%' },
  gameName: { fontSize: 18, fontWeight: '800', color: Colors.text },
  phaseRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  gmBadge: { fontSize: 11, color: Colors.secondary, fontWeight: '700', letterSpacing: 1 },
  phasePill: {
    backgroundColor: Colors.surfaceElevated,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  phasePillText: { fontSize: 10, fontWeight: '800', color: Colors.primary, letterSpacing: 1 },
  practicePill: {
    backgroundColor: Colors.secondary + '33', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1,
    borderWidth: 1, borderColor: Colors.secondary,
  },
  practicePillText: { fontSize: 10, fontWeight: '800', color: Colors.secondary, letterSpacing: 1 },
  practiceStrip: {
    flexDirection: 'row', gap: 8, marginHorizontal: 16, marginBottom: 8,
  },
  practiceAction: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: Colors.border,
    backgroundColor: Colors.surface,
  },
  practiceActionText: { color: Colors.primary, fontSize: 12, fontWeight: '700' },
  readyRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  readyName: { fontSize: 15, color: Colors.text, fontWeight: '600' },
  readyFlags: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  readyLegend: { fontSize: 12, color: Colors.textMuted, marginTop: 12, marginBottom: 8 },
  // `flexShrink: 0` so the action icons keep their size and none is clipped off the right
  // edge: a practice game in play with rations shows eight of them, and without this the
  // row competes with the title for width instead of the title yielding first.
  headerActions: { flexDirection: 'row', width: '100%', justifyContent: 'space-between' },
  headerBtn: { padding: 4 },
  headerBadge: {
    position: 'absolute', top: -2, right: -4, backgroundColor: Colors.danger,
    borderRadius: 8, minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 4,
  },
  statsBar: {
    flexDirection: 'row',
    backgroundColor: Colors.surface,
    marginHorizontal: 16,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  stat: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 20, fontWeight: '800', color: Colors.text },
  statValueDanger: { color: Colors.danger },
  statLabel: { fontSize: 11, color: Colors.textSecondary, marginTop: 2 },
  statDivider: { width: 1, backgroundColor: Colors.border },
  tabBar: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginBottom: 8,
    backgroundColor: Colors.surface,
    borderRadius: 10,
    padding: 4,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  tab: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    paddingVertical: 8, borderRadius: 8, gap: 6,
  },
  activeTab: { backgroundColor: Colors.surfaceElevated },
  tabText: { color: Colors.textSecondary, fontWeight: '600', fontSize: 14 },
  activeTabText: { color: Colors.primary },
  badge: {
    backgroundColor: Colors.danger, borderRadius: 8, minWidth: 16, height: 16,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4,
  },
  badgeText: { color: Colors.white, fontSize: 10, fontWeight: '700' },
  staleChip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    marginHorizontal: 16, marginBottom: 8, paddingVertical: 8, paddingHorizontal: 12,
    borderRadius: 8, backgroundColor: Colors.danger + '1A', borderWidth: 1, borderColor: Colors.danger,
  },
  staleChipText: { color: Colors.danger, fontSize: 13, fontWeight: '600' },
  postGameNote: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginHorizontal: 16, marginBottom: 8, paddingVertical: 8, paddingHorizontal: 12,
    borderRadius: 8, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
  },
  postGameNoteText: { flex: 1, color: Colors.textSecondary, fontSize: 12, lineHeight: 17 },
  content: { flex: 1, marginHorizontal: 16, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: Colors.border },
  alertContainer: { flex: 1, backgroundColor: Colors.surface, padding: 12 },
  footer: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  endBtn: {
    alignSelf: 'center', paddingHorizontal: 24, paddingVertical: 10, borderRadius: 20,
    borderWidth: 1, borderColor: Colors.danger,
  },
  endBtnText: { color: Colors.danger, fontWeight: '600', fontSize: 14 },
  endgameBtn: {
    alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 24, paddingVertical: 10, borderRadius: 20,
    borderWidth: 1, borderColor: Colors.primary,
  },
  endgameBtnText: { color: Colors.primary, fontWeight: '700', fontSize: 14 },
  endgameActions: { flexDirection: 'row', gap: 12 },
  endgameBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 8, paddingVertical: 8, paddingHorizontal: 12,
    borderRadius: 8, backgroundColor: Colors.primary + '1A', borderWidth: 1, borderColor: Colors.primary,
  },
  endgameBannerText: { color: Colors.text, fontSize: 13, fontWeight: '600', flex: 1 },
  // #84: recovery reads as a calmer state than the showdown — the game is decided.
  cleanupBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 8, paddingVertical: 8, paddingHorizontal: 12,
    borderRadius: 8, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border,
  },

  // Setup
  setupBody: { padding: 16, gap: 12 },
  sectionIntro: { color: Colors.textSecondary, fontSize: 14, lineHeight: 20, marginBottom: 4 },
  checkRow: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    backgroundColor: Colors.surface, borderRadius: 12, padding: 16,
    borderWidth: 1, borderColor: Colors.border,
  },
  checkIcon: {
    width: 42, height: 42, borderRadius: 21, backgroundColor: Colors.surfaceElevated,
    alignItems: 'center', justifyContent: 'center',
  },
  checkTitle: { fontSize: 16, fontWeight: '700', color: Colors.text },
  checkSub: { fontSize: 13, color: Colors.textSecondary, marginTop: 2 },

  // Lobby
  lobbyCodeCard: {
    marginHorizontal: 16, marginTop: 4, backgroundColor: Colors.surface,
    borderRadius: 12, padding: 16, borderWidth: 1, borderColor: Colors.border,
  },
  lobbyHeadingRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginHorizontal: 16, marginTop: 16,
  },
  lobbyHeading: { fontSize: 14, fontWeight: '700', color: Colors.text },
  lobbyReady: { fontSize: 13, fontWeight: '700', color: Colors.textSecondary },
  lobbyReadyAll: { color: Colors.success },
  lobbyList: { paddingHorizontal: 16, paddingTop: 8 },
  lobbyRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: Colors.border,
  },
  lobbyName: { fontSize: 15, color: Colors.text, fontWeight: '600', flex: 1 },
  lobbyStatus: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  lobbyStatusText: { fontSize: 12, color: Colors.textSecondary, fontWeight: '600' },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  activeDot: { backgroundColor: Colors.success },
  inactiveDot: { backgroundColor: Colors.textMuted },
  lobbyEmpty: { color: Colors.textSecondary, fontSize: 14, paddingHorizontal: 16, paddingTop: 12, lineHeight: 20 },
  linkBtn: { alignSelf: 'center', paddingVertical: 6 },
  linkBtnText: { color: Colors.textSecondary, fontSize: 14, fontWeight: '600' },
  deleteLinkText: { color: Colors.danger, fontSize: 14, fontWeight: '600' },

  // Results
  resultHero: { alignItems: 'center', gap: 4, paddingVertical: 24 },
  resultHeroLabel: { color: Colors.textSecondary, fontWeight: '800', letterSpacing: 2, fontSize: 12, marginTop: 8 },
  resultHeroTime: { color: Colors.text, fontSize: 44, fontWeight: '800' },
  resultHeroSub: { color: Colors.textSecondary, fontSize: 13 },
  resultRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: Colors.surface, borderRadius: 10, padding: 14,
    borderWidth: 1, borderColor: Colors.border,
  },
  resultName: { fontSize: 15, fontWeight: '600', color: Colors.text },
  resultRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  resultTime: { fontSize: 15, fontWeight: '700', color: Colors.primary, fontVariant: ['tabular-nums'] },
  outTag: {
    fontSize: 10, fontWeight: '800', color: Colors.danger, letterSpacing: 1,
    borderWidth: 1, borderColor: Colors.danger, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1,
  },

  // Modals
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalContent: {
    backgroundColor: Colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 24, paddingBottom: 40,
  },
  modalTitle: { fontSize: 22, fontWeight: '800', color: Colors.text, marginBottom: 4 },
  // #92: the join QR on the GM phone.
  qrWrap: { alignItems: 'center', gap: 8, marginTop: 12 },
  modalSub: { fontSize: 14, color: Colors.textSecondary, marginBottom: 24 },
  codeBlock: {
    backgroundColor: Colors.surfaceElevated, borderRadius: 12, padding: 16, marginBottom: 12,
    borderWidth: 1, borderColor: Colors.border,
  },
  gmCodeBlock: { borderColor: Colors.secondary + '66' },
  codeLabel: { fontSize: 11, color: Colors.textSecondary, fontWeight: '700', letterSpacing: 1, marginBottom: 4 },
  codeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  codeValue: { fontSize: 32, fontWeight: '800', color: Colors.text, letterSpacing: 8 },
  copyBtn: { padding: 8 },
  codeDesc: { fontSize: 12, color: Colors.textSecondary },
  closeBtn: {
    marginTop: 8, paddingVertical: 14, borderRadius: 12,
    backgroundColor: Colors.surfaceElevated, alignItems: 'center',
  },
  closeBtnText: { color: Colors.text, fontWeight: '600', fontSize: 16 },
  rulesInput: {
    backgroundColor: Colors.surfaceElevated, borderRadius: 12, borderWidth: 1, borderColor: Colors.border,
    color: Colors.text, fontSize: 15, padding: 14, minHeight: 120, marginBottom: 16,
  },
  quickAction: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 10, marginBottom: 12,
  },
  // Co-GM messages (#40)
  gmMsgList: { maxHeight: 300, marginBottom: 12 },
  gmMsgEmpty: { color: Colors.textMuted, fontSize: 13, textAlign: 'center', paddingVertical: 24 },
  gmMsgItem: {
    backgroundColor: Colors.surfaceElevated, borderRadius: 10, padding: 10,
    borderWidth: 1, borderColor: Colors.border,
  },
  gmMsgMeta: { color: Colors.secondary, fontSize: 11, fontWeight: '700', marginBottom: 2 },
  gmMsgText: { color: Colors.text, fontSize: 14, lineHeight: 19 },
  gmMsgInput: {
    backgroundColor: Colors.surfaceElevated, borderRadius: 12, borderWidth: 1, borderColor: Colors.border,
    color: Colors.text, fontSize: 15, padding: 14, minHeight: 70, marginBottom: 16,
  },
  quickActionText: { color: Colors.primary, fontSize: 14, fontWeight: '600' },
  durationInput: {
    backgroundColor: Colors.surfaceElevated, borderRadius: 12, borderWidth: 1, borderColor: Colors.border,
    color: Colors.text, fontSize: 18, fontWeight: '700', padding: 14, marginTop: 6,
  },
  inputDisabled: { opacity: 0.5, color: Colors.textMuted },
  settingHint: { fontSize: 12, color: Colors.textMuted, marginTop: 6, marginBottom: 8 },
  settingError: { fontSize: 12, color: Colors.danger, fontWeight: '600', marginTop: 6, marginBottom: 8 },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12,
    borderTopWidth: 1, borderTopColor: Colors.border,
  },
  toggleLabel: { fontSize: 15, fontWeight: '600', color: Colors.text },
  toggleHint: { fontSize: 12, color: Colors.textSecondary, marginTop: 2 },
  modalActions: { flexDirection: 'row', gap: 12, marginTop: 12 },
});
