import { createVerifier } from './coding-verifier.js';

createVerifier({
  repoRoot: '/repo', workspaceRoot: '/workspace',
  commands: [
    ['node', '/usr/local/lib/neeko/prepare-coding-store.mjs', 'install', '--local-store-dir', '.neeko-pnpm-store'], ['pnpm', 'typecheck'], ['pnpm', 'test'],
  ],
}).listen(8790, '0.0.0.0');
