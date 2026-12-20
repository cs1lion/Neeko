import { createResearchServer } from './research-service.js';

// Dedicated internal container. No shared state, model, browser or task runtime.
function fail(): never {
  console.error('[research] startup failed');
  process.exit(1);
}
try {
  const env = process.env;
  const port = Number(env.NEEKO_RESEARCH_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail();
  createResearchServer({
    token: env.NEEKO_RESEARCH_TOKEN ?? '',
    docHosts: env.NEEKO_RESEARCH_DOC_HOSTS?.trim()
      ? env.NEEKO_RESEARCH_DOC_HOSTS.split(',').map(host => host.trim().toLowerCase())
      : undefined,
    searxngUrl: env.NEEKO_RESEARCH_SEARXNG_URL,
    privateDocs: env.NEEKO_RESEARCH_PRIVATE_DOCS ? JSON.parse(env.NEEKO_RESEARCH_PRIVATE_DOCS) : undefined,
  }).on('error', fail).listen(port, '0.0.0.0');
} catch { fail(); }
