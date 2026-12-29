/**
 * Firestore security-rules tests. Run with `npm run test:rules` (from web/), which boots the
 * Firestore emulator with the real `firestore.rules` under a `demo-` project, so nothing here
 * can reach production.
 *
 * Seeding goes through the admin SDK (bypasses rules); every assertion goes through the client
 * SDK as a mock-authenticated user. Each scenario gets its own game.
 */
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  addDoc, arrayUnion, collection, collectionGroup, connectFirestoreEmulator, deleteDoc,
  deleteField, doc, getDoc, getDocs, initializeFirestore, limit, orderBy, query, serverTimestamp,
  setDoc, setLogLevel, Timestamp, updateDoc, where, type Firestore,
} from 'firebase/firestore';

const PROJECT = 'demo-outdoor-gm-rules';
const [HOST, PORT] = (process.env.FIRESTORE_EMULATOR_HOST ?? '').split(':');
if (!HOST || !PORT) throw new Error('Run through `npm run test:rules` — no Firestore emulator found.');

setLogLevel('silent');
const admin = createRequire(import.meta.url)('../../functions/node_modules/firebase-admin');
const adminDb = admin.initializeApp({ projectId: PROJECT }).firestore();

const apps: FirebaseApp[] = [];
const clients = new Map<string, Firestore>();
/** A client signed in as `uid`, or signed out for null. */
function as(uid: string | null): Firestore {
  const key = uid ?? '(anon)';
  let db = clients.get(key);
  if (!db) {
    const app = initializeApp({ projectId: PROJECT, apiKey: 'x' }, key);
    apps.push(app);
    db = initializeFirestore(app, {});
    connectFirestoreEmulator(db, HOST, Number(PORT), uid ? { mockUserToken: { sub: uid } } : {});
    clients.set(key, db);
  }
  return db;
}
afterAll(() => Promise.all(apps.map((a) => deleteApp(a))));

/** Terse on purpose: the default matchers dump whole Firestore snapshots on failure. */
const outcome = (p: Promise<unknown>) => p.then(() => 'allowed', (e) => e?.code ?? String(e));
const allowed = async (p: Promise<unknown>) => expect(await outcome(p)).toBe('allowed');
const denied = async (p: Promise<unknown>) => expect(await outcome(p)).toBe('permission-denied');

const GM = 'gm1', CREW = 'crew1', CREW2 = 'crew2', PLAYER = 'player1', OTHER = 'player2', OUTSIDER = 'outsider';
const minsAgo = (m: number) => admin.firestore.Timestamp.fromMillis(Date.now() - m * 60_000);

let n = 0;
type Data = Record<string, unknown>;
/** Seed a whole game: every role, and at least one doc in every subcollection. */
async function game(over: Data = {}, members: Record<string, Data> = {}): Promise<string> {
  const id = `g${++n}`;
  const g = adminDb.collection('games').doc(id);
  const b = adminDb.batch();
  b.set(g, {
    name: 'T', playerCode: 'PPPPPP', creatorId: GM,
    status: 'active', phase: 'play', startedAt: minsAgo(60),
    config: { durationMinutes: 240, rationIntervalMinutes: 60, spectatorMapEnabled: true, spectatorDelayMinutes: 2 },
    ...over,
  });
  b.set(adminDb.collection('gameSecrets').doc(id), { gmCode: 'GGGGGG', crewCode: 'CCCCCC' });
  const roles: Record<string, string> = { [GM]: 'gm', [CREW]: 'crew', [CREW2]: 'crew', [PLAYER]: 'player', [OTHER]: 'player' };
  for (const [uid, role] of Object.entries(roles)) {
    b.set(g.collection('members').doc(uid), { userId: uid, role, displayName: uid, email: `${uid}@x.test`, ...members[uid] });
  }
  const put = (col: string, docId: string, data: Data) => b.set(g.collection(col).doc(docId), data);
  put('checkpoints', 'cp1', { name: 'Hidden', latitude: 1, longitude: 1 });
  put('runbook', 'r1', { checkpointId: 'cp1', priority: 1 });
  put('storylines', 's1', { name: 'S', order: 0 });
  put('locations', OTHER, { userId: OTHER, latitude: 1, longitude: 1 });
  put('arrivals', 'a1', { playerId: OTHER, timestamp: minsAgo(5) });
  put('broadcasts', 'global', { message: 'hi', targetPlayerId: null, createdAt: minsAgo(5) });
  put('broadcasts', 'forOther', { message: 'psst', targetPlayerId: OTHER, createdAt: minsAgo(5) });
  put('broadcasts', 'gmOnly', { message: 'x', targetPlayerId: '__gms__', audience: 'gm-only', createdAt: minsAgo(5) });
  put('scheduledEvents', 'mine', { type: 'broadcast', message: 'm', offsetMinutes: 5, firedAt: null, assigneeId: CREW, createdAt: minsAgo(9) });
  put('scheduledEvents', 'theirs', { type: 'broadcast', message: 'm', offsetMinutes: 9, firedAt: null, assigneeId: CREW2, createdAt: minsAgo(9) });
  put('scheduledEvents', 'nobodys', { type: 'broadcast', message: 'm', offsetMinutes: 9, firedAt: null, createdAt: minsAgo(9) });
  put('rations', `${OTHER}_0`, { playerId: OTHER, status: 'pending', cardNumber: 7, submittedAt: minsAgo(5) });
  put('rations', `${PLAYER}_0`, { playerId: PLAYER, status: 'pending', cardNumber: 8, submittedAt: minsAgo(5) });
  put('summary', 'report', { x: 1 });
  put('rules', 'rule1', { number: 1, text: 't' });
  put('redemptions', 'red1', { playerId: OTHER, status: 'pending', submittedAt: minsAgo(5) });
  put('obligations', 'o1', { playerId: OTHER, status: 'open', dueAt: minsAgo(-5) });
  put('obligations', 'o2', { playerId: PLAYER, status: 'open', dueAt: minsAgo(-5) });
  put('items', 'i1', { number: 1, kind: 'medkit' });
  put('checkpointTrips', 't1', { x: 1 });
  put('locationTrail', 'l1', { x: 1 });
  put('rationWindowPings', '0', { x: 1 });
  put('starvationSweeps', '0', { x: 1 });
  put('entryTrips', 'e1', { trippedAt: minsAgo(5) });
  put('roster', 'current', { rows: [] });
  put('markers', 'global', { name: 'Open', audiencePlayerIds: null });
  put('markers', 'forOther', { name: 'Theirs', audiencePlayerIds: [OTHER] });
  await b.commit();
  return id;
}
const col = (uid: string | null, g: string, c: string) => collection(as(uid), 'games', g, c);
const at = (uid: string | null, g: string, c: string, id: string) => doc(as(uid), 'games', g, c, id);
const gdoc = (uid: string | null, g: string) => doc(as(uid), 'games', g);

describe('read matrix (during play)', () => {
  // collection → a doc that is not the caller's own → who may get it
  const READS: [string, string, string[]][] = [
    ['checkpoints', 'cp1', [GM, PLAYER]],
    ['runbook', 'r1', [GM]],
    ['storylines', 's1', [GM]],
    ['members', OTHER, [GM]],
    ['locations', OTHER, [GM]],
    ['arrivals', 'a1', [GM]],
    ['broadcasts', 'global', [GM, PLAYER, CREW]],
    ['broadcasts', 'forOther', [GM]],
    ['broadcasts', 'gmOnly', [GM]],
    ['scheduledEvents', 'theirs', [GM, CREW]],
    ['rations', `${OTHER}_0`, [GM]],
    ['summary', 'report', [GM]],
    ['rules', 'rule1', [GM, PLAYER, CREW]],
    ['redemptions', 'red1', [GM]],
    ['obligations', 'o1', [GM]],
    ['items', 'i1', [GM]],
    ['checkpointTrips', 't1', []],
    ['locationTrail', 'l1', [GM]],
    ['rationWindowPings', '0', []],
    ['starvationSweeps', '0', []],
    ['entryTrips', 'e1', [GM]],
    ['roster', 'current', [GM, PLAYER]],
    ['markers', 'global', [GM, PLAYER, CREW]],
    ['markers', 'forOther', [GM]],
  ];
  const shared = game();
  for (const uid of [GM, PLAYER, CREW, OUTSIDER, null]) {
    for (const [c, id, who] of READS) {
      const ok = uid !== null && who.includes(uid);
      it(`${uid ?? 'signed-out'} ${ok ? 'reads' : 'cannot read'} ${c}/${id}`, async () => {
        const g = await shared;
        await (ok ? allowed : denied)(getDoc(at(uid, g, c, id)));
      });
    }
    const member = uid === GM || uid === PLAYER || uid === CREW;
    it(`${uid ?? 'signed-out'} ${member ? 'reads' : 'cannot read'} the game doc`, async () => {
      await (member ? allowed : denied)(getDoc(gdoc(uid, await shared)));
    });
  }
  // Whole-collection listeners: what a non-GM must never be able to subscribe to.
  for (const uid of [PLAYER, CREW, OUTSIDER]) {
    for (const c of ['runbook', 'storylines', 'members', 'locations', 'arrivals', 'rations', 'items',
      'obligations', 'redemptions', 'entryTrips', 'locationTrail', 'summary', 'markers', 'broadcasts']) {
      it(`${uid} cannot list all ${c}`, async () => denied(getDocs(col(uid, await shared, c))));
    }
  }
});

describe('queries the clients actually issue', () => {
  const shared = game();
  it('GM: every dashboard subscription', async () => {
    const g = await shared;
    for (const c of ['checkpoints', 'runbook', 'storylines', 'members', 'locations', 'items', 'obligations', 'markers', 'rules', 'summary']) {
      await allowed(getDocs(col(GM, g, c)));
    }
    await allowed(getDocs(query(col(GM, g, 'arrivals'), orderBy('timestamp', 'desc'), limit(50))));
    await allowed(getDocs(query(col(GM, g, 'broadcasts'), orderBy('createdAt', 'desc'), limit(100))));
    await allowed(getDocs(query(col(GM, g, 'broadcasts'), where('audience', '==', 'gm-only'))));
    await allowed(getDocs(query(col(GM, g, 'rations'), orderBy('submittedAt', 'desc'), limit(200))));
    await allowed(getDocs(query(col(GM, g, 'redemptions'), orderBy('submittedAt', 'desc'), limit(200))));
    await allowed(getDocs(query(col(GM, g, 'scheduledEvents'), orderBy('createdAt', 'asc'))));
    await allowed(getDocs(query(col(GM, g, 'entryTrips'), orderBy('trippedAt', 'desc'), limit(100))));
  });
  it('crew: run sheet and rulebook', async () => {
    const g = await shared;
    const snap = await getDocs(query(col(CREW, g, 'scheduledEvents'), orderBy('offsetMinutes', 'asc')));
    expect(snap.size).toBe(3);
    await allowed(getDocs(col(CREW, g, 'rules')));
  });
  it('player: broadcasts, markers, checkpoints, obligations, rulebook', async () => {
    const g = await shared;
    await allowed(getDocs(query(col(PLAYER, g, 'broadcasts'), where('targetPlayerId', '==', null))));
    await allowed(getDocs(query(col(PLAYER, g, 'broadcasts'), where('targetPlayerId', '==', PLAYER))));
    await allowed(getDocs(query(col(PLAYER, g, 'markers'), where('audiencePlayerIds', '==', null))));
    await allowed(getDocs(query(col(PLAYER, g, 'markers'), where('audiencePlayerIds', 'array-contains', PLAYER))));
    await allowed(getDocs(col(PLAYER, g, 'checkpoints')));
    await allowed(getDocs(query(col(PLAYER, g, 'obligations'), where('playerId', '==', PLAYER))));
    await allowed(getDocs(col(PLAYER, g, 'rules')));
    await allowed(getDoc(at(PLAYER, g, 'roster', 'current')));
  });
  it('player: own ration and redemption docs before they exist', async () => {
    const g = await shared;
    await allowed(getDoc(at(PLAYER, g, 'rations', `${PLAYER}_9`)));
    await allowed(getDoc(at(PLAYER, g, 'redemptions', `${PLAYER}_9`)));
  });
  it('everyone: "my games" collection-group query, own uid only', async () => {
    await shared;
    for (const u of [GM, PLAYER, CREW]) {
      await allowed(getDocs(query(collectionGroup(as(u), 'members'), where('userId', '==', u))));
    }
    await denied(getDocs(query(collectionGroup(as(PLAYER), 'members'), where('userId', '==', OTHER))));
  });
});

describe('crew (#109)', () => {
  const tick = () => ({ doneAt: serverTimestamp(), doneBy: CREW, doneByName: 'Gus' });
  it('ticks off their own row', async () => {
    const g = await game();
    await allowed(updateDoc(at(CREW, g, 'scheduledEvents', 'mine'), tick()));
  });
  it('cannot tick off someone else\'s or an unassigned row', async () => {
    const g = await game();
    await denied(updateDoc(at(CREW, g, 'scheduledEvents', 'theirs'), tick()));
    await denied(updateDoc(at(CREW, g, 'scheduledEvents', 'nobodys'), tick()));
  });
  it('cannot sign off as somebody else', async () => {
    const g = await game();
    await denied(updateDoc(at(CREW, g, 'scheduledEvents', 'mine'), { ...tick(), doneBy: CREW2 }));
  });
  it('cannot change what a row does, reassign it, create or delete', async () => {
    const g = await game();
    for (const patch of [{ message: 'z' }, { offsetMinutes: 1 }, { firedAt: serverTimestamp() }, { assigneeId: CREW2 }, { type: 'x' }]) {
      await denied(updateDoc(at(CREW, g, 'scheduledEvents', 'mine'), { ...tick(), ...patch }));
    }
    await denied(addDoc(col(CREW, g, 'scheduledEvents'), { assigneeId: CREW }));
    await denied(deleteDoc(at(CREW, g, 'scheduledEvents', 'mine')));
  });
  it('cannot write game, checkpoints, runbook, broadcasts, rules, items or a location', async () => {
    const g = await game();
    await denied(updateDoc(gdoc(CREW, g), { phase: 'results' }));
    for (const c of ['checkpoints', 'runbook', 'storylines', 'broadcasts', 'rules', 'items', 'markers']) {
      await denied(addDoc(col(CREW, g, c), { x: 1 }));
    }
    await denied(setDoc(at(CREW, g, 'locations', CREW), { userId: CREW, latitude: 1, longitude: 1 }));
  });
  it('cannot promote themselves or edit another member', async () => {
    const g = await game();
    await denied(updateDoc(at(CREW, g, 'members', CREW), { role: 'gm' }));
    await denied(updateDoc(at(CREW, g, 'members', CREW), { spectator: true }));
    await denied(updateDoc(at(CREW, g, 'members', PLAYER), { out: true }));
    await allowed(updateDoc(at(CREW, g, 'members', CREW), { fcmToken: 'tok' }));
  });
  it('never sees locations in cleanup', async () => {
    const g = await game({ phase: 'cleanup' });
    await denied(getDocs(col(CREW, g, 'locations')));
  });
  it('cannot reach the spectator map by marking themselves out', async () => {
    // State a crew member can produce alone: out + a server-clock outAt, then wait it out.
    const g = await game();
    await updateDoc(at(CREW, g, 'members', CREW), { out: true, outAt: serverTimestamp() }).catch(() => {});
    const m = await adminDb.doc(`games/${g}/members/${CREW}`).get();
    if (m.data().out !== true) return; // blocked at the write — also fine
    await m.ref.update({ outAt: minsAgo(5) });
    await denied(getDocs(col(CREW, g, 'locations')));
  });
});

describe('player member doc', () => {
  it('normal self-writes work', async () => {
    const g = await game();
    const me = at(PLAYER, g, 'members', PLAYER);
    await allowed(updateDoc(me, { fcmToken: 't' }));
    await allowed(updateDoc(me, { archived: true }));
    await allowed(updateDoc(me, { sos: true, sosAt: serverTimestamp(), sosLocation: null, sosAckAt: null }));
    await allowed(updateDoc(me, { out: true, outAt: serverTimestamp(), cause: 'self' }));
    await allowed(updateDoc(me, { deathLocation: { latitude: 1, longitude: 1 } }));
    await allowed(updateDoc(me, { killedBy: OTHER, killedByName: 'o', deathManifest: 'bag' }));
  });
  it('cannot change role, userId, district, spectator, or forge an SOS ack', async () => {
    const g = await game();
    const me = at(PLAYER, g, 'members', PLAYER);
    for (const patch of [{ role: 'gm' }, { role: 'crew' }, { userId: OTHER }, { district: 3 }, { spectator: true },
      { sosAckAt: serverTimestamp() }, { role: deleteField() }]) {
      await denied(updateDoc(me, patch));
    }
    await denied(updateDoc(at(PLAYER, g, 'members', OTHER), { out: true }));
    await denied(setDoc(at(OUTSIDER, g, 'members', OUTSIDER), { userId: OUTSIDER, role: 'player' }));
  });
  it('cannot backdate outAt', async () => {
    const g = await game();
    await denied(updateDoc(at(PLAYER, g, 'members', PLAYER), { out: true, outAt: Timestamp.fromMillis(Date.now() - 600_000) }));
  });
  it('cannot revise killedBy or the manifest once set', async () => {
    const g = await game({}, { [PLAYER]: { out: true, outAt: minsAgo(1), killedBy: OTHER, deathManifest: 'bag' } });
    const me = at(PLAYER, g, 'members', PLAYER);
    await denied(updateDoc(me, { killedBy: 'x' }));
    await denied(updateDoc(me, { deathManifest: 'none' }));
    await allowed(updateDoc(at(GM, g, 'members', PLAYER), { killedBy: 'x' }));
  });
  it('cannot bring themselves back to life', async () => {
    const g = await game({}, { [PLAYER]: { out: true, outAt: minsAgo(5) } });
    const me = at(PLAYER, g, 'members', PLAYER);
    await denied(updateDoc(me, { out: false }));
    await denied(updateDoc(me, { out: deleteField() }));
    await allowed(updateDoc(me, { archived: true })); // other self-writes still work when dead
    await allowed(updateDoc(at(GM, g, 'members', PLAYER), { out: false, outAt: null, cause: deleteField() }));
  });
  it('member delete-lock: closed in play, open in lobby and practice', async () => {
    const play = await game();
    await denied(deleteDoc(at(PLAYER, play, 'members', PLAYER)));
    await denied(deleteDoc(at(GM, play, 'members', PLAYER)));
    const lobby = await game({ phase: 'lobby' });
    await denied(deleteDoc(at(PLAYER, lobby, 'members', OTHER)));
    await allowed(deleteDoc(at(PLAYER, lobby, 'members', PLAYER)));
    await allowed(deleteDoc(at(GM, lobby, 'members', OTHER)));
    const practice = await game({ practice: true });
    await allowed(deleteDoc(at(GM, practice, 'members', PLAYER)));
  });
});

describe('locations, spectators, cleanup (#84/#99/#102)', () => {
  const list = async (g: string) => getDocs(col(PLAYER, g, 'locations'));
  const dead = (over: Data = {}) => ({ [PLAYER]: { out: true, outAt: minsAgo(5), ...over } });
  it('player writes only their own valid position', async () => {
    const g = await game();
    const ok = { userId: PLAYER, latitude: 40, longitude: -80 };
    await allowed(setDoc(at(PLAYER, g, 'locations', PLAYER), ok));
    await denied(setDoc(at(PLAYER, g, 'locations', OTHER), { ...ok, userId: OTHER }));
    await denied(setDoc(at(PLAYER, g, 'locations', PLAYER), { ...ok, latitude: 91 }));
    await denied(setDoc(at(OUTSIDER, g, 'locations', OUTSIDER), { ...ok, userId: OUTSIDER }));
    await denied(setDoc(at(GM, g, 'locations', GM), { ...ok, userId: GM }));
  });
  it('living player: denied', async () => denied(list(await game())));
  it('dead, countdown served: allowed in play, endgame and cleanup', async () => {
    for (const phase of ['play', 'endgame', 'cleanup']) await allowed(list(await game({ phase }, dead())));
  });
  it('dead, countdown running: denied', async () => denied(list(await game({}, dead({ outAt: minsAgo(1) })))));
  it('dead, countdown running, GM granted: allowed', async () =>
    allowed(list(await game({}, dead({ outAt: minsAgo(1), spectator: true })))));
  it('granted but alive: denied', async () => denied(list(await game({}, { [PLAYER]: { spectator: true } }))));
  it('dead, map disabled: denied', async () => denied(list(await game({ config: {} }, dead()))));
  it('dead, in results: denied', async () => denied(list(await game({ phase: 'results' }, dead()))));
  it('cleanup: a living player sees everyone', async () => allowed(list(await game({ phase: 'cleanup' }))));
  it('drops: a player marks one recovered in cleanup only, those fields only', async () => {
    const patch = { clearedBy: PLAYER, clearedByName: 'p', clearedAt: serverTimestamp() };
    const g = await game({ phase: 'cleanup' });
    await allowed(updateDoc(at(PLAYER, g, 'markers', 'global'), patch));
    await denied(updateDoc(at(PLAYER, g, 'markers', 'global'), { ...patch, latitude: 9 }));
    await denied(updateDoc(at(PLAYER, await game(), 'markers', 'global'), patch));
    await denied(updateDoc(at(OUTSIDER, g, 'markers', 'global'), patch));
  });
});

describe('game doc', () => {
  it('GM runs every phase transition', async () => {
    const d = gdoc(GM, await game({ phase: 'setup', startedAt: null }));
    await allowed(updateDoc(d, { phase: 'lobby' }));
    await allowed(updateDoc(d, { phase: 'play', startedAt: serverTimestamp() }));
    await allowed(updateDoc(d, { phase: 'endgame' }));
    await allowed(updateDoc(d, { phase: 'cleanup', cleanupStartedAt: serverTimestamp() }));
    await allowed(updateDoc(d, { phase: 'play', cleanupStartedAt: null }));
    await allowed(updateDoc(d, { phase: 'results', status: 'ended', endedAt: serverTimestamp() }));
    await allowed(updateDoc(d, { phase: 'play', status: 'active', endedAt: null, cleanupStartedAt: null }));
  });
  it('frozen knobs in play/endgame/cleanup; other config still editable', async () => {
    for (const phase of ['play', 'endgame', 'cleanup']) {
      const d = gdoc(GM, await game({ phase }));
      for (const k of ['durationMinutes', 'rationIntervalMinutes', 'spectatorDelayMinutes']) {
        await denied(updateDoc(d, { [`config.${k}`]: 1 }));
      }
      await denied(updateDoc(d, { 'config.spectatorMapEnabled': false }));
      await denied(updateDoc(d, { startedAt: serverTimestamp() }));
      await allowed(updateDoc(d, { 'config.batterySaver': true }));
    }
    await allowed(updateDoc(gdoc(GM, await game({ phase: 'lobby' })), { 'config.durationMinutes': 1 }));
  });
  it('GM cannot touch codes, creator, practice, winner or deletedAt; nobody creates or deletes', async () => {
    const d = gdoc(GM, await game());
    for (const p of [{ gmCode: 'X' }, { playerCode: 'X' }, { crewCode: 'X' }, { creatorId: 'X' }, { practice: true }, { winnerId: 'X' }, { deletedAt: serverTimestamp() }]) {
      await denied(updateDoc(d, p));
    }
    await denied(deleteDoc(d));
    await denied(setDoc(doc(as(GM), 'games', 'new'), { name: 'x' }));
  });
  it('soft-deleted: GM reads, player and crew do not', async () => {
    const g = await game({ phase: 'results', deletedAt: minsAgo(1) });
    await allowed(getDoc(gdoc(GM, g)));
    await denied(getDoc(gdoc(PLAYER, g)));
    await denied(getDoc(gdoc(CREW, g)));
  });
  it('only a GM reads the GM and crew join codes, and no client writes them', async () => {
    const g = await game();
    const codes = (u: string | null) => doc(as(u), 'gameSecrets', g);
    await allowed(getDoc(codes(GM)));
    for (const u of [PLAYER, CREW, OUTSIDER, null]) await denied(getDoc(codes(u)));
    await denied(getDocs(collection(as(PLAYER), 'gameSecrets')));
    await denied(updateDoc(codes(GM), { gmCode: 'X' }));
  });
});

describe('server-owned and GM-owned writes', () => {
  it('clients cannot write server-only collections, GM included', async () => {
    const g = await game();
    for (const u of [GM, PLAYER, CREW]) {
      for (const [c, id] of [['arrivals', 'a1'], ['summary', 'report'], ['redemptions', 'red1'], ['obligations', 'o2'],
        ['checkpointTrips', 't1'], ['locationTrail', 'l1'], ['entryTrips', 'e1'], ['roster', 'current'],
        ['rationWindowPings', '0'], ['starvationSweeps', '0']]) {
        await denied(updateDoc(at(u, g, c, id), { status: 'satisfied' }));
      }
    }
  });
  it('GM authors everything; player authors none of it', async () => {
    const g = await game();
    for (const c of ['checkpoints', 'runbook', 'storylines', 'broadcasts', 'scheduledEvents', 'rules', 'items', 'markers']) {
      const ref = await addDoc(col(GM, g, c), { x: 1 });
      await allowed(updateDoc(ref, { x: 2 }));
      await allowed(deleteDoc(ref));
      await denied(addDoc(col(PLAYER, g, c), { x: 1 }));
    }
    await allowed(updateDoc(at(GM, g, 'members', PLAYER), { role: 'crew' }));
    await allowed(updateDoc(at(GM, g, 'rations', `${PLAYER}_0`), { status: 'valid' }));
  });
  it('player cannot approve or create a ration, or swap the card number after submitting', async () => {
    const g = await game();
    await denied(updateDoc(at(PLAYER, g, 'rations', `${PLAYER}_0`), { status: 'valid' }));
    await denied(setDoc(at(PLAYER, g, 'rations', `${PLAYER}_1`), { playerId: PLAYER, status: 'pending' }));
    await denied(updateDoc(at(PLAYER, g, 'rations', `${PLAYER}_0`), { cardNumber: 99 }));
  });
  it('broadcast dismissal: own uid only, visible messages only', async () => {
    const g = await game();
    await allowed(updateDoc(at(PLAYER, g, 'broadcasts', 'global'), { dismissedBy: arrayUnion(PLAYER) }));
    await denied(updateDoc(at(PLAYER, g, 'broadcasts', 'global'), { dismissedBy: arrayUnion(OTHER) }));
    await denied(updateDoc(at(PLAYER, g, 'broadcasts', 'global'), { message: 'z' }));
    await denied(updateDoc(at(PLAYER, g, 'broadcasts', 'forOther'), { dismissedBy: arrayUnion(PLAYER) }));
    await denied(updateDoc(at(PLAYER, g, 'broadcasts', 'gmOnly'), { dismissedBy: arrayUnion(PLAYER) }));
  });
  it('profiles and internal collections', async () => {
    await allowed(setDoc(doc(as(PLAYER), 'users', PLAYER), { displayName: 'p' }));
    await denied(getDoc(doc(as(OTHER), 'users', PLAYER)));
    await denied(getDoc(doc(as(PLAYER), 'rateLimits', PLAYER)));
  });
});
