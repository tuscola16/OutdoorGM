import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  doc,
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
} from 'firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { gameConfig, gamePhase } from '@/services/gameService';
import type { Game, Checkpoint, RunbookEntry, Storyline, GameMember, PlayerLocation, Arrival, GamePhase, RationSubmission, ScheduledEvent, EntryTrip, RevealedMarker, GameItem, Obligation, Redemption } from '@shared/types';
import { LocationStabilizer, type StabilizedLocation } from '@shared/common/locationStabilizer';

interface GameContextValue {
  game: Game | null;
  phase: GamePhase;
  myRole: 'player' | 'gm' | null;
  checkpoints: Checkpoint[];
  /** Runbook entries (GM only, #60) — the behavior attached to checkpoints. */
  runbookEntries: RunbookEntry[];
  members: GameMember[];
  /**
   * Player positions as they should be DRAWN (#82) — jump-suppressed and annotated with
   * `held`/`stale`/`confidenceM`. A superset of `PlayerLocation`, so existing consumers
   * are unaffected. Raw fixes in Firestore and checkpoint evaluation are untouched.
   */
  playerLocations: StabilizedLocation[];
  arrivals: Arrival[];
  /** Ration submissions awaiting/holding GM review (GM only). */
  rations: RationSubmission[];
  /** #105: the numbered-card registry (GM only) — every printed card. */
  items: GameItem[];
  /** #104: open orders with a deadline (GM only) — "who is on a clock right now". */
  obligations: Obligation[];
  /** #106: cards awaiting or holding a GM verdict. */
  redemptions: Redemption[];
  /** Run-sheet timed actions (GM only, #11). */
  scheduledEvents: ScheduledEvent[];
  /** Runbook entries that have actually fired, per player (GM only, #67/#73). */
  entryTrips: EntryTrip[];
  /** #117: GM-only authoring metadata; empty for players and crew. */
  storylines: Storyline[];
  /** Revealed checkpoint markers (#48). GM-side this doubles as the #84 drop list. */
  markers: RevealedMarker[];
  loadGame: (gameId: string, role: 'player' | 'gm') => void;
  clearGame: () => void;
}

const GameContext = createContext<GameContextValue | null>(null);

export function GameProvider({ children }: { children: React.ReactNode }) {
  const [gameId, setGameId] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<'player' | 'gm' | null>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [runbookEntries, setRunbookEntries] = useState<RunbookEntry[]>([]);
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  const [members, setMembers] = useState<GameMember[]>([]);
  const [playerLocations, setPlayerLocations] = useState<StabilizedLocation[]>([]);
  /** #82: per-player jump suppression for the map (ref so it survives re-renders). */
  const stabilizer = useRef(new LocationStabilizer());

  // #82: keep the display accuracy ceiling in sync with the game's config, so a GM can
  // retune it mid-game without a redeploy.
  useEffect(() => {
    const max = gameConfig(game).maxDisplayAccuracyMeters;
    if (typeof max === 'number') stabilizer.current.setMaxAccuracy(max);
  }, [game]);
  const [arrivals, setArrivals] = useState<Arrival[]>([]);
  const [rations, setRations] = useState<RationSubmission[]>([]);
  const [items, setItems] = useState<GameItem[]>([]);
  const [obligations, setObligations] = useState<Obligation[]>([]);
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [scheduledEvents, setScheduledEvents] = useState<ScheduledEvent[]>([]);
  const [entryTrips, setEntryTrips] = useState<EntryTrip[]>([]);
  const [markers, setMarkers] = useState<RevealedMarker[]>([]);

  const loadGame = useCallback((id: string, role: 'player' | 'gm') => {
    setGameId(id);
    setMyRole(role);
  }, []);

  // Only null the keys here — each subscription effect below clears its own slice of
  // state in its cleanup, which runs exactly when the listener is torn down (gameId →
  // null, or a real game switch). Wiping the data arrays here too would clobber a
  // same-game re-mount: navigating between two screens of the same game (e.g. Game ↔
  // Runbook) batches clearGame()+loadGame() so `gameId` ends unchanged, the listeners
  // never re-fire, and the just-cleared data would never be repopulated.
  const clearGame = useCallback(() => {
    setGameId(null);
    setMyRole(null);
  }, []);

  // Game document
  useEffect(() => {
    if (!gameId) return;
    const unsub = onSnapshot(
      doc(db, Collections.GAMES, gameId),
      (snap) => {
        if (snap.exists()) setGame({ id: snap.id, ...snap.data() } as Game);
      },
      (err) => console.error('[GameContext] game listener error', err)
    );
    return () => { unsub(); setGame(null); };
  }, [gameId]);

  // Checkpoints
  useEffect(() => {
    if (!gameId) return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.CHECKPOINTS),
      (snap) => setCheckpoints(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Checkpoint))),
      (err) => console.error('[GameContext] checkpoints listener error', err)
    );
    return () => { unsub(); setCheckpoints([]); };
  }, [gameId]);

  // Runbook entries (GMs only, #60)
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.RUNBOOK),
      (snap) => setRunbookEntries(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RunbookEntry))),
      (err) => console.error('[GameContext] runbook listener error', err)
    );
    return () => { unsub(); setRunbookEntries([]); };
  }, [gameId, myRole]);

  // Storylines (GMs only, #117) — authoring metadata over the runbook. Sorted here rather
  // than in the query: the collection is tiny, read whole, and sorting client-side keeps it
  // index-free.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.STORYLINES),
      (snap) => setStorylines(
        snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as Storyline))
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name))
      ),
      (err) => console.error('[GameContext] storylines listener error', err)
    );
    return () => { unsub(); setStorylines([]); };
  }, [gameId, myRole]);

  // Members (GMs only)
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.MEMBERS),
      (snap) => setMembers(snap.docs.map((d) => ({ userId: d.id, ...d.data() } as GameMember))),
      (err) => console.error('[GameContext] members listener error', err)
    );
    return () => { unsub(); setMembers([]); };
  }, [gameId, myRole]);

  // Player locations (GMs only)
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.LOCATIONS),
      // #82: raw fixes in, drawable positions out. See common/locationStabilizer.ts.
      (snap) =>
        setPlayerLocations(
          stabilizer.current.stabilize(
            snap.docs.map((d) => ({ ...d.data() } as PlayerLocation))
          )
        ),
      (err) => console.error('[GameContext] locations listener error', err)
    );
    return () => { unsub(); setPlayerLocations([]); stabilizer.current.reset(); };
  }, [gameId, myRole]);

  // Arrivals
  useEffect(() => {
    if (!gameId) return;
    const unsub = onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.ARRIVALS),
        orderBy('timestamp', 'desc'),
        limit(50)
      ),
      (snap) => setArrivals(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Arrival))),
      (err) => console.error('[GameContext] arrivals listener error', err)
    );
    return () => { unsub(); setArrivals([]); };
  }, [gameId]);

  // Rations (GMs only) — the review feed.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.RATIONS),
        orderBy('submittedAt', 'desc'),
        limit(200)
      ),
      (snap) => setRations(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RationSubmission))),
      (err) => console.error('[GameContext] rations listener error', err)
    );
    return () => { unsub(); setRations([]); };
  }, [gameId, myRole]);

  /**
   * The numbered-card registry (GM only, #105).
   *
   * Unordered and unlimited on purpose: this is an inventory, not a feed. Sorting is a
   * view concern (the registry groups by kind, the ration review looks cards up by id),
   * and a game holds tens of cards, not thousands — Day 1's whole supply was 53.
   */
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.ITEMS),
      (snap) => setItems(snap.docs.map((d) => ({ id: d.id, ...d.data() } as GameItem))),
      (err) => console.error('[GameContext] items listener error', err)
    );
    return () => { unsub(); setItems([]); };
  }, [gameId, myRole]);

  /**
   * Obligations (GM only, #104) — the whole collection, because the GM's question is
   * "who is on a clock right now" across the field. The player-side query lives on the
   * mobile play screen and is scoped to their own uid, which is all the rules allow.
   */
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.OBLIGATIONS),
      (snap) => setObligations(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Obligation))),
      (err) => console.error('[GameContext] obligations listener error', err)
    );
    return () => { unsub(); setObligations([]); };
  }, [gameId, myRole]);

  // Redemptions (GM only, #106) — the review queue, newest first like the ration feed.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.REDEMPTIONS),
        orderBy('submittedAt', 'desc'),
        limit(200)
      ),
      (snap) => setRedemptions(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Redemption))),
      (err) => console.error('[GameContext] redemptions listener error', err)
    );
    return () => { unsub(); setRedemptions([]); };
  }, [gameId, myRole]);

  // Run-sheet (GM only, #11).
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS),
        orderBy('createdAt', 'asc')
      ),
      (snap) => setScheduledEvents(snap.docs.map((d) => ({ id: d.id, ...d.data() } as ScheduledEvent))),
      (err) => console.error('[GameContext] scheduledEvents listener error', err)
    );
    return () => { unsub(); setScheduledEvents([]); };
  }, [gameId, myRole]);

  // Entry trips (GM only, #67/#73) — the authoritative log of runbook entries that fired.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.ENTRY_TRIPS),
        orderBy('trippedAt', 'desc'),
        limit(100)
      ),
      (snap) => setEntryTrips(snap.docs.map((d) => ({ id: d.id, ...d.data() } as EntryTrip))),
      (err) => console.error('[GameContext] entryTrips listener error', err)
    );
    return () => { unsub(); setEntryTrips([]); };
  }, [gameId, myRole]);

  // Revealed markers (#48). GMs read the whole collection — it is the player-visible
  // projection of the checkpoints they already have, so it adds no access. It is here for
  // #84: every checkpoint is projected into `markers` when recovery opens, so this
  // collection IS the drop list and `clearedAt` is the tally.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    const unsub = onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.MARKERS),
      (snap) => setMarkers(snap.docs.map((d) => ({ ...d.data() } as RevealedMarker))),
      (err) => console.error('[GameContext] markers listener error', err)
    );
    return () => { unsub(); setMarkers([]); };
  }, [gameId, myRole]);

  return (
    <GameContext.Provider
      value={{ game, phase: gamePhase(game), myRole, checkpoints, runbookEntries, storylines, members, playerLocations, arrivals, rations, items, obligations, redemptions, scheduledEvents, entryTrips, markers, loadGame, clearGame }}
    >
      {children}
    </GameContext.Provider>
  );
}

export function useGame(): GameContextValue {
  const ctx = useContext(GameContext);
  if (!ctx) throw new Error('useGame must be used within GameProvider');
  return ctx;
}
