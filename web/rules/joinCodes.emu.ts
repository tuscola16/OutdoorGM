/**
 * The join-code callables, run directly against the Firestore emulator: where the codes are
 * stored, that each still opens the right door, and that un-migrated games keep working.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, it } from 'vitest';

const PROJECT = 'demo-outdoor-gm-joincodes';
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run through `npm run test:rules`.');
process.env.GCLOUD_PROJECT = PROJECT;

const require = createRequire(import.meta.url);
const admin = require('../../functions/node_modules/firebase-admin');
const db = admin.initializeApp({ projectId: PROJECT }).firestore();
const fns = require('../../functions/lib/games.js');

const ctx = (uid: string) => ({ auth: { uid, token: { email: `${uid}@x.test` } } });
const join = (uid: string, code: string) => fns.joinGameByCode.run({ code, displayName: uid }, ctx(uid));
const gameOf = async (id: string) => (await db.doc(`games/${id}`).get()).data();
const codesOf = async (id: string) => (await db.doc(`gameSecrets/${id}`).get()).data();

let id: string;
beforeAll(async () => {
  ({ gameId: id } = await fns.createGame.run({ name: 'G', displayName: 'gm' }, ctx('gm')));
});

it('createGame and cloneGame keep the GM and crew codes off the game doc', async () => {
  const { gameId: copy } = await fns.cloneGame.run({ sourceGameId: id, displayName: 'gm' }, ctx('gm'));
  for (const g of [id, copy]) {
    const game = await gameOf(g);
    expect(game.playerCode).toHaveLength(6);
    expect(game).not.toHaveProperty('gmCode');
    expect(game).not.toHaveProperty('crewCode');
    expect(await codesOf(g)).toEqual({ gmCode: expect.any(String), crewCode: expect.any(String) });
  }
  expect((await codesOf(copy)).gmCode).not.toBe((await codesOf(id)).gmCode);
});

it('each code joins as its own role', async () => {
  await db.doc(`games/${id}`).update({ phase: 'lobby' });
  const { gmCode, crewCode } = await codesOf(id);
  const { playerCode } = await gameOf(id);
  expect(await join('p', playerCode)).toEqual({ gameId: id, role: 'player' });
  expect(await join('g2', gmCode)).toEqual({ gameId: id, role: 'gm' });
  expect(await join('c', crewCode.toLowerCase())).toEqual({ gameId: id, role: 'crew' });
  await expect(join('x', 'ZZZZZZ')).rejects.toMatchObject({ code: 'not-found' });
});

it('an ended game refuses its GM code', async () => {
  await db.doc('games/ended').set({ status: 'ended', phase: 'results', playerCode: 'EEEEEE' });
  await db.doc('gameSecrets/ended').set({ gmCode: 'EEEEE2', crewCode: 'EEEEE3' });
  await expect(join('late', 'EEEEE2')).rejects.toMatchObject({ code: 'not-found' });
});

it('an un-migrated game works before and after the migration script', async () => {
  await db.doc('games/old').set({ name: 'Old', status: 'active', phase: 'play', playerCode: 'AAAAA2', gmCode: 'AAAAA3', crewCode: 'AAAAA4' });
  expect(await join('early', 'AAAAA3')).toEqual({ gameId: 'old', role: 'gm' });

  const script = fileURLToPath(new URL('../../functions/scripts/migrateJoinCodes.js', import.meta.url));
  // `emulators:exec` sets FIREBASE_CONFIG, which would point the script at the other test project.
  const env = { ...process.env, GCLOUD_PROJECT: PROJECT, FIREBASE_CONFIG: JSON.stringify({ projectId: PROJECT }) };
  const migrate = (...args: string[]) =>
    execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });

  expect(migrate('--dry')).toContain('would move old');
  expect(await codesOf('old')).toBeUndefined();
  expect(migrate()).toContain('moved old');
  expect(await gameOf('old')).toEqual({ name: 'Old', status: 'active', phase: 'play', playerCode: 'AAAAA2' });
  expect(await codesOf('old')).toEqual({ gmCode: 'AAAAA3', crewCode: 'AAAAA4' });
  expect(migrate()).toContain('0 of'); // re-running moves nothing
  expect(await join('later', 'AAAAA3')).toEqual({ gameId: 'old', role: 'gm' });
  expect(await join('helper', 'AAAAA4')).toEqual({ gameId: 'old', role: 'crew' });
});

it('hard-deleting a game takes its codes with it', async () => {
  const { gameId } = await fns.createGame.run({ name: 'Bin', displayName: 'gm' }, ctx('gm'));
  await fns.deleteGame.run({ gameId }, ctx('gm'));
  expect(await gameOf(gameId)).toBeUndefined();
  expect(await codesOf(gameId)).toBeUndefined();
});
