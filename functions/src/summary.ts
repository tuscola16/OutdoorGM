import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';

/**
 * The after-action report (ROADMAP #112).
 *
 * **Day 1 planned 210 minutes and ran 87.** No deaths for the first 46 minutes, then eleven
 * in 41. Four of six ration windows never happened; voucher sites 3, 4 and 5 never opened;
 * the second gear drop and the whole end-game never ran; two of six auto player-count
 * broadcasts fired.
 *
 * **None of that is visible anywhere.** The rows that earn this report are the zeros — the
 * entry that never fired, the site nobody reached, the run-sheet row that came and went —
 * and a zero is precisely what you cannot see by scrolling a feed of things that happened.
 * It is the calibration the workbook's Drop Plan tab was trying to guess at, and the
 * difference between planning next year from data and planning it from memory.
 *
 * **Written before any purge.** #100's retention fix spares `arrivals`, `checkpointTrips`
 * and `entryTrips` when `config.locationTrail` is on — but Day 1 ran with it *off*, and a
 * game like that is exactly the one whose numbers are hardest to reconstruct. So this rides
 * the `cleanup` transition, ahead of everything that deletes.
 *
 * Deliberately a **rollup, not the retention**. It is a few kilobytes that survive whatever
 * the purge takes, so the interesting questions have an answer even for a game that kept
 * nothing else.
 */

interface SummaryPlayer {
  playerId: string;
  name: string;
  outAt: admin.firestore.Timestamp | null;
  survivedMinutes: number | null;
  rationsSubmitted: number;
  rationsMissed: number;
  arrivals: number;
  killedBy?: string | null;
  killedByName?: string | null;
}

const DEFAULT_DURATION = 210;
const DEFAULT_RATION_INTERVAL = 30;

/** Whole minutes between two stamps, or null when either is missing. */
function minutesBetween(
  from: admin.firestore.Timestamp | null | undefined,
  to: admin.firestore.Timestamp | null | undefined
): number | null {
  if (!from?.toMillis || !to?.toMillis) return null;
  return Math.max(0, Math.round((to.toMillis() - from.toMillis()) / 60_000));
}

/**
 * Build and write `games/{gameId}/summary/report`.
 *
 * Exported rather than being a trigger of its own so it can run inside the existing
 * `cleanup` transition — one more read-heavy pass at a moment that is already read-heavy,
 * rather than a second function racing the purge.
 *
 * Every failure is swallowed by the caller: a report is a nice-to-have and the recovery
 * phase is not.
 */
export async function writeGameSummary(
  db: admin.firestore.Firestore,
  gameId: string,
  game: admin.firestore.DocumentData
): Promise<void> {
  const gameRef = db.collection('games').doc(gameId);
  const cfg = game.config ?? {};
  const startedAt = (game.startedAt ?? null) as admin.firestore.Timestamp | null;
  const now = admin.firestore.Timestamp.now();

  const [membersSnap, arrivalsSnap, rationsSnap, tripsSnap, runbookSnap, cpSnap, eventsSnap] =
    await Promise.all([
      gameRef.collection('members').get(),
      gameRef.collection('arrivals').get(),
      gameRef.collection('rations').get(),
      gameRef.collection('entryTrips').get(),
      gameRef.collection('runbook').get(),
      gameRef.collection('checkpoints').get(),
      gameRef.collection('scheduledEvents').get(),
    ]);

  const plannedMinutes = Number(cfg.durationMinutes ?? DEFAULT_DURATION);
  const intervalMinutes = Number(cfg.rationIntervalMinutes ?? DEFAULT_RATION_INTERVAL);
  const actualMinutes = minutesBetween(startedAt, now);

  // --- Players -------------------------------------------------------------------------
  const arrivalsByPlayer = new Map<string, number>();
  for (const d of arrivalsSnap.docs) {
    const pid = d.data().playerId as string | undefined;
    if (pid) arrivalsByPlayer.set(pid, (arrivalsByPlayer.get(pid) ?? 0) + 1);
  }
  const rationsByPlayer = new Map<string, Set<number>>();
  for (const d of rationsSnap.docs) {
    const r = d.data();
    if (r.status === 'rejected') continue;
    const pid = r.playerId as string | undefined;
    if (!pid) continue;
    const set = rationsByPlayer.get(pid) ?? new Set<number>();
    set.add(Number(r.intervalIndex));
    rationsByPlayer.set(pid, set);
  }

  const players: SummaryPlayer[] = [];
  for (const d of membersSnap.docs) {
    const m = d.data();
    // #91: `everPlayer` catches someone promoted to GM mid-game, whose run would otherwise
    // vanish from the report along with their role — the exact Day 2 problem.
    if (!isPlayerRole(m.role) && m.everPlayer !== true) continue;

    const outAt = (m.playerRun?.outAt ?? m.outAt ?? null) as admin.firestore.Timestamp | null;
    const survivedMinutes = m.playerRun?.durationMs != null
      ? Math.round(m.playerRun.durationMs / 60_000)
      : minutesBetween(startedAt, outAt ?? now);

    /**
     * Windows missed, counted only over windows this player was *alive for*.
     *
     * Counting to the end of the planned game would credit every death with a string of
     * missed meals, which says nothing about compliance and would swamp the number that
     * matters — four of six windows on Day 1 never happened *for anyone*.
     */
    const ate = rationsByPlayer.get(d.id) ?? new Set<number>();
    const windowsAlive = survivedMinutes != null && intervalMinutes > 0
      ? Math.max(0, Math.floor(survivedMinutes / intervalMinutes))
      : 0;
    let missed = 0;
    for (let i = 0; i < windowsAlive; i++) if (!ate.has(i)) missed++;

    players.push({
      playerId: d.id,
      name: (m.displayName as string) ?? 'Player',
      outAt,
      survivedMinutes,
      rationsSubmitted: ate.size,
      rationsMissed: missed,
      arrivals: arrivalsByPlayer.get(d.id) ?? 0,
      killedBy: (m.killedBy as string | null) ?? null,
      killedByName: (m.killedByName as string | null) ?? null,
    });
  }
  players.sort((a, b) => (b.survivedMinutes ?? -1) - (a.survivedMinutes ?? -1));

  /**
   * Deaths per window — the shape of the game.
   *
   * Day 1's whole pacing lesson is in this one array: no deaths for 46 minutes, then eleven
   * in 41. The workbook's model assumed 1–2 per 30-minute window, evenly spread, and this
   * is the measurement that shows how wrong that was and in which direction.
   */
  const deathsByWindow: { windowIndex: number; deaths: number }[] = [];
  if (startedAt && intervalMinutes > 0) {
    const windows = Math.max(1, Math.ceil(plannedMinutes / intervalMinutes));
    for (let i = 0; i < windows; i++) deathsByWindow.push({ windowIndex: i, deaths: 0 });
    for (const p of players) {
      if (!p.outAt?.toMillis) continue;
      const i = Math.floor(
        (p.outAt.toMillis() - startedAt.toMillis()) / (intervalMinutes * 60_000)
      );
      if (i >= 0 && i < deathsByWindow.length) deathsByWindow[i].deaths++;
    }
  }

  // --- Checkpoints. A site with zero arrivals is the row worth reading. ------------------
  const arrivalsByCheckpoint = new Map<string, { n: number; first: admin.firestore.Timestamp | null }>();
  for (const d of arrivalsSnap.docs) {
    const a = d.data();
    const id = a.checkpointId as string | undefined;
    if (!id) continue;
    const cur = arrivalsByCheckpoint.get(id) ?? { n: 0, first: null };
    cur.n++;
    const ts = a.timestamp as admin.firestore.Timestamp | undefined;
    if (ts?.toMillis && (!cur.first || ts.toMillis() < cur.first.toMillis())) cur.first = ts;
    arrivalsByCheckpoint.set(id, cur);
  }
  const checkpoints = cpSnap.docs.map((d) => {
    const hit = arrivalsByCheckpoint.get(d.id);
    return {
      checkpointId: d.id,
      name: (d.data().name as string) ?? 'Checkpoint',
      arrivals: hit?.n ?? 0,
      firstArrivalAt: hit?.first ?? null,
    };
  }).sort((a, b) => b.arrivals - a.arrivals);

  // --- Runbook entries. `fires: 0` is the interesting row. -------------------------------
  const firesByEntry = new Map<string, { n: number; first: admin.firestore.Timestamp | null }>();
  for (const d of tripsSnap.docs) {
    const t = d.data();
    const id = t.entryId as string | undefined;
    if (!id) continue;
    const cur = firesByEntry.get(id) ?? { n: 0, first: null };
    cur.n++;
    const ts = t.trippedAt as admin.firestore.Timestamp | undefined;
    if (ts?.toMillis && (!cur.first || ts.toMillis() < cur.first.toMillis())) cur.first = ts;
    firesByEntry.set(id, cur);
  }
  const entries = runbookSnap.docs.map((d) => {
    const e = d.data();
    const hit = firesByEntry.get(d.id);
    return {
      entryId: d.id,
      name: (e.name as string) ?? 'Entry',
      trigger: (e.trigger as string) ?? 'always-on',
      fires: hit?.n ?? 0,
      firstFiredAt: hit?.first ?? null,
    };
  }).sort((a, b) => a.fires - b.fires); // zeros first — they are the point

  // --- Run sheet: planned versus actual. -------------------------------------------------
  const runSheet = eventsSnap.docs.map((d) => {
    const e = d.data();
    const firedAt = (e.firedAt ?? null) as admin.firestore.Timestamp | null;
    return {
      eventId: d.id,
      type: (e.type as string) ?? 'broadcast',
      offsetMinutes: (e.offsetMinutes as number | null) ?? null,
      firedAt,
      // How late, in minutes. Day 1's first gear drop was scheduled for minute 60 and
      // announced at minute 80 — twenty minutes late, and then three times (#101).
      lateMinutes: firedAt && startedAt && typeof e.offsetMinutes === 'number'
        ? Math.round(
            (firedAt.toMillis() - startedAt.toMillis()) / 60_000 - e.offsetMinutes
          )
        : null,
    };
  }).sort((a, b) => (a.offsetMinutes ?? 0) - (b.offsetMinutes ?? 0));

  await gameRef.collection('summary').doc('report').set({
    plannedMinutes,
    actualMinutes,
    startedAt,
    endedAt: now,
    players,
    deathsByWindow,
    checkpoints,
    entries,
    runSheet,
    generatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  functions.logger.info(`[summary] wrote after-action report for ${gameId}`, {
    gameId,
    players: players.length,
    plannedMinutes,
    actualMinutes,
    entriesNeverFired: entries.filter((e) => e.fires === 0).length,
    sitesNeverReached: checkpoints.filter((c) => c.arrivals === 0).length,
  });
}
