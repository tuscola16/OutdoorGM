import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { collection, doc, query, where, orderBy, limit, onSnapshot, type QuerySnapshot } from '@react-native-firebase/firestore';
import { LocationStabilizer, type StabilizedLocation } from '@/common/locationStabilizer';
import { auth, db } from '@/services/firebase';
import { Collections } from '@/services/firebase';
import { gameConfig, gamePhase } from '@/services/gameService';
import type {
  Game,
  Checkpoint,
  RunbookEntry,
  GameMember,
  PlayerLocation,
  Arrival,
  EntryTrip,
  GamePhase,
  Broadcast,
  RationSubmission,
  ScheduledEvent,
  RevealedMarker,
  Obligation,
} from '@/types';

interface GameContextValue {
  game: Game | null;
  phase: GamePhase;
  myRole: 'player' | 'gm' | null;
  checkpoints: Checkpoint[];
  /** Runbook entries (GM only, #60). The behavior attached to checkpoints. */
  runbookEntries: RunbookEntry[];
  members: GameMember[];
  /**
   * Player positions as they should be DRAWN (#82) — jump-suppressed and annotated with
   * `held`/`stale`/`confidenceM`. A superset of `PlayerLocation`, so existing consumers
   * are unaffected; maps can opt into the extra fields. Raw fixes are untouched in
   * Firestore, and checkpoint evaluation is entirely unaffected by this.
   */
  playerLocations: StabilizedLocation[];
  arrivals: Arrival[];
  /**
   * Runbook entries that actually fired, per player (GM only, #67/#73).
   *
   * #83: this is the mobile GM feed's "alerts" half — the authoritative record of what
   * genuinely pushed. A bare crossing writes an `arrival` and stays silent, so a feed built
   * from `arrivals` alone shows the GM a list that does not match their phone.
   */
  entryTrips: EntryTrip[];
  /** GM→player messages. Players see only global + their own targeted messages. */
  broadcasts: Broadcast[];
  /** Ration submissions awaiting/holding GM review (GM only). */
  rations: RationSubmission[];
  /**
   * #104: open orders with a deadline. A player sees only their own (the countdown is
   * the whole point); a GM sees everyone's, because "who is on a clock right now" is the
   * question they had no answer to.
   */
  obligations: Obligation[];
  /** Run-sheet timed actions (GM only, #11). */
  scheduledEvents: ScheduledEvent[];
  /** Revealed checkpoint markers (#48). Players see those they're the audience for;
   * GMs see all. The player map's only checkpoint data. */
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
  const [members, setMembers] = useState<GameMember[]>([]);
  const [playerLocations, setPlayerLocations] = useState<StabilizedLocation[]>([]);
  /** #82: per-player jump suppression for the map. Held in a ref so it survives
   *  re-renders and keeps its history across snapshots. */
  const stabilizer = useRef(new LocationStabilizer());

  // #82: keep the display accuracy ceiling in sync with the game's config, so a GM can
  // retune it mid-game without a rebuild.
  useEffect(() => {
    const max = gameConfig(game).maxDisplayAccuracyMeters;
    if (typeof max === 'number') stabilizer.current.setMaxAccuracy(max);
  }, [game]);
  const [arrivals, setArrivals] = useState<Arrival[]>([]);
  const [entryTrips, setEntryTrips] = useState<EntryTrip[]>([]);
  const [broadcasts, setBroadcasts] = useState<Broadcast[]>([]);
  const [rations, setRations] = useState<RationSubmission[]>([]);
  const [obligations, setObligations] = useState<Obligation[]>([]);
  const [scheduledEvents, setScheduledEvents] = useState<ScheduledEvent[]>([]);
  const [markers, setMarkers] = useState<RevealedMarker[]>([]);

  const loadGame = useCallback((id: string, role: 'player' | 'gm') => {
    setGameId(id);
    setMyRole(role);
  }, []);

  const clearGame = useCallback(() => {
    setGameId(null);
    setMyRole(null);
    setGame(null);
    setCheckpoints([]);
    setRunbookEntries([]);
    setMembers([]);
    setPlayerLocations([]);
    stabilizer.current.reset(); // #82 — don't carry one game's positions into the next
    setArrivals([]);
    setEntryTrips([]);
    setBroadcasts([]);
    setRations([]);
    setScheduledEvents([]);
    setMarkers([]);
  }, []);

  // Subscribe to game document
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(doc(db, Collections.GAMES, gameId), 
        (snap) => {
          if (snap.exists()) setGame({ id: snap.id, ...snap.data() } as Game);
        },
        (err: Error) => console.error('[GameContext] game listener error', err)
      );
  }, [gameId]);

  // Subscribe to checkpoints
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(collection(db, Collections.GAMES, gameId, Collections.CHECKPOINTS), 
        (snap) => {
          setCheckpoints(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Checkpoint)));
        },
        (err: Error) => console.error('[GameContext] checkpoints listener error', err)
      );
  }, [gameId]);

  // Subscribe to runbook entries (GM only, #60). The behavior attached to checkpoints;
  // players never read it (they only experience the broadcasts/pushes it produces).
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(collection(db, Collections.GAMES, gameId, Collections.RUNBOOK), 
        (snap) => {
          setRunbookEntries(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RunbookEntry)));
        },
        (err: Error) => console.error('[GameContext] runbook listener error', err)
      );
  }, [gameId, myRole]);

  // Subscribe to members
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(collection(db, Collections.GAMES, gameId, Collections.MEMBERS), 
        (snap) => {
          setMembers(snap.docs.map((d) => ({ userId: d.id, ...d.data() } as GameMember)));
        },
        (err: Error) => console.error('[GameContext] members listener error', err)
      );
  }, [gameId, myRole]);

  // Subscribe to player locations (GMs only)
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(collection(db, Collections.GAMES, gameId, Collections.LOCATIONS),
        (snap) => {
          // #82: raw fixes in, drawable positions out. See common/locationStabilizer.ts.
          setPlayerLocations(
            stabilizer.current.stabilize(
              snap.docs.map((d) => ({ ...d.data() } as PlayerLocation))
            )
          );
        },
        (err: Error) => console.error('[GameContext] locations listener error', err)
      );
  }, [gameId, myRole]);

  // #82: also drop the stabilizer's per-player history whenever the locations listener is
  // torn down (game switch / role change), not just in clearGame(). A direct
  // loadGame(otherGame) changes gameId without calling clearGame, and a player who is a
  // member of both games would otherwise have their first fix in the new game compared
  // against a position from the old one — and suppressed as an implausible jump.
  useEffect(() => {
    return () => { stabilizer.current.reset(); };
  }, [gameId, myRole]);

  // Subscribe to arrivals
  useEffect(() => {
    if (!gameId) return;
    return onSnapshot(query(collection(db, Collections.GAMES, gameId, Collections.ARRIVALS), orderBy('timestamp', 'desc'), limit(50)), 
        (snap) => {
          setArrivals(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Arrival)));
        },
        (err: Error) => console.error('[GameContext] arrivals listener error', err)
      );
  }, [gameId]);

  // Entry trips (GM only, #67/#73) — the authoritative log of runbook entries that FIRED.
  // #83: the mobile GM feed's alerts half. A bare crossing writes an arrival and stays
  // silent, so a feed built from arrivals alone contradicts the GM's own phone.
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(
      query(
        collection(db, Collections.GAMES, gameId, Collections.ENTRY_TRIPS),
        orderBy('trippedAt', 'desc'),
        limit(100)
      ),
      (snap: QuerySnapshot) => setEntryTrips(snap.docs.map((d) => ({ id: d.id, ...d.data() } as EntryTrip))),
      (err: Error) => console.error('[GameContext] entryTrips listener error', err)
    );
  }, [gameId, myRole]);

  // Subscribe to broadcasts. GMs see every message; players see global messages
  // (targetPlayerId == null) plus ones targeted at them. Firestore can't OR those
  // in one query, so players run two listeners and merge.
  useEffect(() => {
    if (!gameId) return;
    const col = collection(db, Collections.GAMES, gameId, Collections.BROADCASTS);

    if (myRole === 'gm') {
      return onSnapshot(
        query(col, orderBy('createdAt', 'desc'), limit(100)),
        (snap: QuerySnapshot) => setBroadcasts(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Broadcast))),
        (err: Error) => console.error('[GameContext] broadcasts listener error', err)
      );
    }

    const uid = auth.currentUser?.uid;
    const merged = new Map<string, Broadcast>();
    const emit = () =>
      setBroadcasts(
        [...merged.values()].sort(
          (a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0)
        )
      );
    const handle = (snap: QuerySnapshot) => {
      snap.docChanges().forEach((c) => {
        if (c.type === 'removed') merged.delete(c.doc.id);
        else merged.set(c.doc.id, { id: c.doc.id, ...c.doc.data() } as Broadcast);
      });
      emit();
    };
    const unsubGlobal = col
      .where('targetPlayerId', '==', null)
      .onSnapshot(handle, (err: Error) => console.error('[GameContext] global broadcasts error', err));
    const unsubMine = uid
      ? col
          .where('targetPlayerId', '==', uid)
          .onSnapshot(handle, (err: Error) => console.error('[GameContext] my broadcasts error', err))
      : () => {};
    return () => {
      unsubGlobal();
      unsubMine();
    };
  }, [gameId, myRole]);

  // Subscribe to ration submissions (GM review feed only).
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(query(collection(db, Collections.GAMES, gameId, Collections.RATIONS), orderBy('submittedAt', 'desc'), limit(200)), 
        (snap) => setRations(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RationSubmission))),
        (err: Error) => console.error('[GameContext] rations listener error', err)
      );
  }, [gameId, myRole]);

  /**
   * Subscribe to obligations (#104).
   *
   * Two different queries behind one field, because the two roles need different things
   * and the rules allow exactly that: a GM reads the whole collection, a player reads only
   * rows where `playerId` is their own uid. A player issuing the GM's query would simply be
   * denied and the listener would die, so the split is not cosmetic.
   */
  useEffect(() => {
    if (!gameId || !myRole) return;
    const uid = auth.currentUser?.uid;
    if (myRole === 'player' && !uid) return;
    const col = collection(db, Collections.GAMES, gameId, Collections.OBLIGATIONS);
    const q = myRole === 'gm' ? col : query(col, where('playerId', '==', uid!));
    return onSnapshot(
      q,
      (snap) => setObligations(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Obligation))),
      (err: Error) => console.error('[GameContext] obligations listener error', err)
    );
  }, [gameId, myRole]);

  // Subscribe to the run-sheet (GM only, #11).
  useEffect(() => {
    if (!gameId || myRole !== 'gm') return;
    return onSnapshot(query(collection(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS), orderBy('createdAt', 'asc')), 
        (snap) => setScheduledEvents(snap.docs.map((d) => ({ id: d.id, ...d.data() } as ScheduledEvent))),
        (err: Error) => console.error('[GameContext] scheduledEvents listener error', err)
      );
  }, [gameId, myRole]);

  // Subscribe to revealed checkpoint markers (#48). GMs see all; players see only
  // markers they're the audience for (global `audiencePlayerIds == null`, plus ones
  // that array-contain their uid). Firestore can't OR those in one query, so players
  // run two listeners and merge — the same shape as the broadcasts subscription above.
  useEffect(() => {
    if (!gameId) return;
    const col = collection(db, Collections.GAMES, gameId, Collections.MARKERS);

    if (myRole === 'gm') {
      return onSnapshot(
        col,
        (snap: QuerySnapshot) => setMarkers(snap.docs.map((d) => ({ ...d.data() } as RevealedMarker))),
        (err: Error) => console.error('[GameContext] markers listener error', err)
      );
    }

    const uid = auth.currentUser?.uid;
    const merged = new Map<string, RevealedMarker>();
    const emit = () => setMarkers([...merged.values()]);
    const handle = (snap: QuerySnapshot) => {
      snap.docChanges().forEach((c) => {
        if (c.type === 'removed') merged.delete(c.doc.id);
        else merged.set(c.doc.id, { ...c.doc.data() } as RevealedMarker);
      });
      emit();
    };
    const unsubGlobal = col
      .where('audiencePlayerIds', '==', null)
      .onSnapshot(handle, (err: Error) => console.error('[GameContext] global markers error', err));
    const unsubMine = uid
      ? col
          .where('audiencePlayerIds', 'array-contains', uid)
          .onSnapshot(handle, (err: Error) => console.error('[GameContext] my markers error', err))
      : () => {};
    return () => {
      unsubGlobal();
      unsubMine();
    };
  }, [gameId, myRole]);

  return (
    <GameContext.Provider
      value={{ game, phase: gamePhase(game), myRole, checkpoints, runbookEntries, members, playerLocations, arrivals, entryTrips, broadcasts, rations, obligations, scheduledEvents, markers, loadGame, clearGame }}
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
