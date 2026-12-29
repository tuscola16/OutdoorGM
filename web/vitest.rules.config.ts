import { defineConfig } from 'vitest/config';

// Security-rules tests need the Firestore emulator, so they live outside `npm test`'s
// default glob (*.emu.ts) and run through `npm run test:rules`.
export default defineConfig({
  test: { include: ['rules/**/*.emu.ts'], environment: 'node', testTimeout: 20_000 },
});
