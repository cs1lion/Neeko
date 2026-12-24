import { createVerifier, MIN_VERIFIER_TOKEN_LENGTH } from './coding-verifier.js';

const token = process.env.NEEKO_CODING_VERIFIER_TOKEN?.trim() ?? '';
if (token.length < MIN_VERIFIER_TOKEN_LENGTH) {
  console.error(
    `[coding-verifier] refusing to start: NEEKO_CODING_VERIFIER_TOKEN missing/short (min ${MIN_VERIFIER_TOKEN_LENGTH} chars)`,
  );
  process.exit(1);
}

createVerifier({
  repoRoot: '/repo', workspaceRoot: '/workspace',
  commands: [
    ['node', '/usr/local/lib/neeko/prepare-coding-store.mjs', 'install', '--local-store-dir', '.neeko-pnpm-store'], ['pnpm', 'typecheck'], ['pnpm', 'test'],
  ],
  token,
}).listen(8790, '0.0.0.0');
