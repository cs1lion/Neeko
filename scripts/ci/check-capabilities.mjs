#!/usr/bin/env node
// Neeko capabilities manifest drift gate (zero dependencies, runs before `pnpm install`).
//
// Validates `apps/client/public/models/neeko_capabilities.json` against the real
// registries declared in the protocol package, the client engine and the gateway
// voice guard:
//
//   1. Structural integrity: version / presets / custom / slots / choreographies
//      field types and value domains.
//   2. Reference closure: combinableWith / mutuallyExclusiveWith /
//      recommendedExpressions / choreography timeline expressions, vfxEye,
//      vfxHead, motion and outfitPreset all point at declared items.
//   3. Cross-protocol consistency: DEFAULT_PRESET_MOODS, DEFAULT_MOTION_SLOTS,
//      DEFAULT_CHOREOGRAPHIES, PERFORMANCE_EYE_VFX_SET, PERFORMANCE_HEAD_VFX_SET
//      in `packages/protocol/src/performance.ts` agree with the manifest.
//   4. Cross-client consistency: custom slot capacity, fixed custom channels and
//      their alias table, engine combo ids, and referenced VRMA files on disk.
//   5. Gateway consistency: COMBO_FALLBACK_MOOD keys, standing/sit-only motion
//      sets and VFX sets agree with the manifest.
//
// Pure validation helpers are exported for `check-capabilities.test.mjs`; the CLI
// entrypoint only runs when this file is executed directly (mirrors
// `scripts/ci/check-hygiene.mjs`).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_PATH = 'apps/client/public/models/neeko_capabilities.json';
export const ANIMATION_MANIFEST_PATH = 'apps/client/public/animations/manifest.json';

export const SOURCE_PATHS = Object.freeze({
  protocolPerformance: 'packages/protocol/src/performance.ts',
  protocolChoreography: 'packages/protocol/src/choreography.ts',
  protocolVoice: 'packages/protocol/src/voice.ts',
  clientExpressionMapper: 'apps/client/src/engine/expression-mapper.ts',
  clientTypes: 'apps/client/src/engine/types.ts',
  clientChoreography: 'apps/client/src/engine/choreography-engine.ts',
  gatewayGuard: 'apps/gateway/src/voice/voice-action-guard.ts',
});

// Preset moods that are intentionally excluded from the protocol mood whitelist
// (viseme phonemes + blink channels). Mirrors the skip list in
// `packages/protocol/src/performance.ts` (`buildLookup`) and the gateway guard.
export const NON_MOOD_PRESETS = Object.freeze([
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
  'blink',
  'blinkLeft',
  'blinkRight',
]);

const VALID_POSTURE_CONSTRAINTS = Object.freeze(['any', 'stand_only', 'sit_only']);
const VALID_SLOT_CHANNELS = Object.freeze([
  'lowerBody',
  'torsoSpine',
  'leftArm',
  'rightArm',
  'headGaze',
]);

// ---------------------------------------------------------------------------
// Source-text extractors (protocol constants are not exported; the gate reads
// the real source files instead of hardcoding a mirror list).
// ---------------------------------------------------------------------------

/** Extract a `const NAME: readonly string[] = [...]` / `new Set<string>([...])` array. */
export function extractStringArray(source, name) {
  const re = new RegExp(
    `const\\s+${name}\\s*(?::[^=]*)?=\\s*(?:new Set(?:<string>)?\\(\\s*)?\\[([\\s\\S]*?)\\]`,
    'm',
  );
  const match = source.match(re);
  if (!match) return null;
  const items = [];
  for (const item of match[1].matchAll(/'([^']*)'|"([^"]*)"/g)) {
    items.push(item[1] ?? item[2]);
  }
  return items;
}

/** Extract a `const NAME = <integer>;` numeric declaration. */
export function extractNumber(source, name) {
  const match = source.match(new RegExp(`const\\s+${name}\\s*=\\s*(\\d+)`));
  return match === null ? null : Number(match[1]);
}

/** Extract the brace-delimited body of a `const NAME: ... = { ... }` literal. */
function extractRecordBody(source, name) {
  const start = source.search(new RegExp(`const\\s+${name}\\s*(?::[^=]*)?=`));
  if (start === -1) return null;
  const brace = source.indexOf('{', start);
  if (brace === -1) return null;
  let depth = 0;
  let end = -1;
  for (let i = brace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  return source.slice(brace + 1, end);
}

/** Parse the record body and invoke `onKey(depth, key, value)` for each key at `depth`. */
function walkRecordBody(body, onKey) {
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === '{' || ch === '[') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth -= 1;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < body.length && body[i] !== quote) i += 1;
      i += 1;
      continue;
    }
    const keyMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(body.slice(i));
    if (keyMatch) {
      const after = i + keyMatch[0].length;
      const valueMatch = /^\s*'([^']*)'|^\s*"([^"]*)"/.exec(body.slice(after));
      const value = valueMatch ? valueMatch[1] ?? valueMatch[2] : undefined;
      onKey(depth, keyMatch[1], value);
      i = after;
      continue;
    }
    i += 1;
  }
}

/** Extract top-level keys of a `const NAME: Readonly<Record<...>> = { ... }` literal. */
export function extractRecordKeys(source, name) {
  const body = extractRecordBody(source, name);
  if (body === null) return null;
  const keys = [];
  walkRecordBody(body, (depth, key) => {
    if (depth === 0 && !keys.includes(key)) keys.push(key);
  });
  return keys;
}

/** Extract `[key, value]` string pairs from a `const NAME: Record<...> = { ... }` literal. */
export function extractRecordEntries(source, name) {
  const body = extractRecordBody(source, name);
  if (body === null) return null;
  const entries = [];
  walkRecordBody(body, (depth, key, value) => {
    if (depth === 0 && value !== undefined) entries.push([key, value]);
  });
  return entries;
}

/** Extract keys of an array literal whose entries carry `id: '...'` (engine preset meta). */
export function extractIdEntries(source, name) {
  const re = new RegExp(
    `const\\s+${name}\\s*:\\s*readonly[\\s\\S]*?=\\s*\\[([\\s\\S]*?)\\]`,
    'm',
  );
  const match = source.match(re);
  if (!match) return null;
  const ids = [];
  for (const entry of match[1].matchAll(/id:\s*'([^']*)'/g)) {
    ids.push(entry[1]);
  }
  return ids;
}

/** Extract the enum values of a `NAME = z.enum(['a', 'b'])` schema declaration. */
export function extractZodEnum(source, name) {
  const match = source.match(new RegExp(`${name}\\s*=\\s*z\\.enum\\(\\[([^\\]]*)\\]\\)`));
  if (!match) return null;
  return [...match[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map((x) => x[1] ?? x[2]);
}

// ---------------------------------------------------------------------------
// Loaders (injectable io keeps the pure helpers testable)
// ---------------------------------------------------------------------------

/** Read a UTF-8 text file; throws an Error carrying the absolute path. */
export function readTextFile(absPath) {
  return fs.readFileSync(absPath, 'utf8');
}

/** Parse the capabilities manifest JSON. Returns `{ manifest, error }` (never throws). */
export function parseManifest(text) {
  try {
    return { manifest: JSON.parse(text), error: null };
  } catch (err) {
    return { manifest: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function readSourceFile(repoRoot, relPath, io) {
  const read = io?.readTextFile ?? readTextFile;
  const absPath = path.resolve(repoRoot, relPath);
  if (!fs.existsSync(absPath)) {
    return { source: null, problem: `${relPath}: source file missing (registry cannot be verified)` };
  }
  return { source: read(absPath), problem: null };
}

/** Assemble the cross-source registry context used by every validation pass. */
export function loadRegistryContext(repoRoot, io = {}) {
  const sources = {};
  const problems = [];
  for (const [key, relPath] of Object.entries(SOURCE_PATHS)) {
    const loaded = readSourceFile(repoRoot, relPath, io);
    sources[key] = loaded.source;
    if (loaded.problem) problems.push(loaded.problem);
  }

  const protocolPerformance = sources.protocolPerformance ?? '';
  const protocolChoreography = sources.protocolChoreography ?? '';
  const protocolVoice = sources.protocolVoice ?? '';
  const clientMapper = sources.clientExpressionMapper ?? '';
  const clientTypes = sources.clientTypes ?? '';
  const clientChoreography = sources.clientChoreography ?? '';
  const gatewayGuard = sources.gatewayGuard ?? '';

  const registry = {
    protocol: {
      presetMoods: extractStringArray(protocolPerformance, 'DEFAULT_PRESET_MOODS') ?? [],
      motionSlots: extractStringArray(protocolPerformance, 'DEFAULT_MOTION_SLOTS') ?? [],
      choreographies: extractStringArray(protocolPerformance, 'DEFAULT_CHOREOGRAPHIES') ?? [],
      eyeVfx: extractStringArray(protocolPerformance, 'PERFORMANCE_EYE_VFX_SET') ?? [],
      headVfx: extractStringArray(protocolPerformance, 'PERFORMANCE_HEAD_VFX_SET') ?? [],
      skeletalChannels: extractStringArray(protocolChoreography, 'SKELETAL_CHANNELS') ?? [],
      outfits: extractZodEnum(protocolVoice, 'VoiceBodyOutfitSchema') ?? [],
    },
    client: {
      maxCustomSlots: extractNumber(clientMapper, 'MAX_CUSTOM_EXPRESSION_SLOTS') ?? null,
      customChannels: extractStringArray(clientTypes, 'CUSTOM_EXPRESSION_CHANNELS') ?? [],
      channelAliasKeys: extractRecordKeys(clientMapper, 'CUSTOM_CHANNEL_ALIASES') ?? [],
      eyeVfx: extractStringArray(clientTypes, 'VFX_EYE_EXPRESSIONS') ?? [],
      headVfx: extractStringArray(clientTypes, 'VFX_HEAD_EXPRESSIONS') ?? [],
      comboPresetIds: extractIdEntries(clientChoreography, 'CHOREOGRAPHY_PRESETS') ?? [],
      engineComboKeys: extractRecordKeys(clientChoreography, 'VOICE_COMBO_PRESETS') ?? [],
    },
    gateway: {
      comboFallbackKeys: extractRecordKeys(gatewayGuard, 'COMBO_FALLBACK_MOOD') ?? [],
      comboFallbackEntries: extractRecordEntries(gatewayGuard, 'COMBO_FALLBACK_MOOD') ?? [],
      standingOnly: extractStringArray(gatewayGuard, 'STANDING_ONLY_MOTIONS') ?? [],
      sitOnly: extractStringArray(gatewayGuard, 'SIT_ONLY_MOTIONS') ?? [],
      eyeVfx: extractStringArray(gatewayGuard, 'EYE_VFX_SET') ?? [],
      headVfx: extractStringArray(gatewayGuard, 'HEAD_VFX_SET') ?? [],
    },
  };

  // Extraction failures are reported as problems: a renamed/removed constant must
  // not silently disable the corresponding check.
  if (registry.protocol.presetMoods.length === 0) {
    problems.push(`${SOURCE_PATHS.protocolPerformance}: DEFAULT_PRESET_MOODS not found by extractor`);
  }
  if (registry.protocol.motionSlots.length === 0) {
    problems.push(`${SOURCE_PATHS.protocolPerformance}: DEFAULT_MOTION_SLOTS not found by extractor`);
  }
  if (registry.protocol.choreographies.length === 0) {
    problems.push(`${SOURCE_PATHS.protocolPerformance}: DEFAULT_CHOREOGRAPHIES not found by extractor`);
  }
  if (registry.client.maxCustomSlots === null) {
    problems.push(`${SOURCE_PATHS.clientExpressionMapper}: MAX_CUSTOM_EXPRESSION_SLOTS not found by extractor`);
  }

  return { registry, problems };
}

// ---------------------------------------------------------------------------
// Validation passes
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function duplicateEntries(items) {
  const seen = new Set();
  const duplicates = [];
  for (const item of items) {
    if (seen.has(item) && !duplicates.includes(item)) duplicates.push(item);
    seen.add(item);
  }
  return duplicates;
}

/** Structural integrity pass: field types, domains and internal duplicates. */
export function structureProblems(manifest) {
  const problems = [];
  const push = (keyPath, message, fix) =>
    problems.push(`${MANIFEST_PATH}: ${keyPath} — ${message}${fix ? ` — fix: ${fix}` : ''}`);

  if (!isPlainObject(manifest)) {
    problems.push(`${MANIFEST_PATH}: root must be a JSON object`);
    return problems;
  }

  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    push('version', 'must be a non-empty semver string', 'set e.g. "2.4.0"');
  }

  const expressions = manifest.expressions;
  if (!isPlainObject(expressions)) {
    push('expressions', 'must be an object with `presets` and `custom`');
    return problems;
  }

  const presets = expressions.presets;
  if (!Array.isArray(presets) || presets.length === 0) {
    push('expressions.presets', 'must be a non-empty array of preset expression ids');
  } else {
    const nonStrings = presets.filter((p) => typeof p !== 'string');
    if (nonStrings.length > 0) {
      push('expressions.presets', `contains non-string entries: ${nonStrings.join(', ')}`);
    }
    const dups = duplicateEntries(presets);
    if (dups.length > 0) {
      push('expressions.presets', `duplicate preset ids: ${dups.join(', ')}`, 'remove duplicates');
    }
  }

  const custom = expressions.custom;
  if (!isPlainObject(custom)) {
    push('expressions.custom', 'must be an object mapping custom expression id to its definition');
  } else {
    for (const [name, def] of Object.entries(custom)) {
      const keyPath = `expressions.custom.${name}`;
      if (!isPlainObject(def)) {
        push(keyPath, 'definition must be an object');
        continue;
      }
      if (def.description !== undefined && typeof def.description !== 'string') {
        push(`${keyPath}.description`, 'must be a string when present');
      }
      for (const field of ['combinableWith', 'mutuallyExclusiveWith']) {
        if (def[field] === undefined) continue;
        if (!Array.isArray(def[field])) {
          push(`${keyPath}.${field}`, 'must be an array of expression ids when present');
          continue;
        }
        const nonStrings = def[field].filter((x) => typeof x !== 'string');
        if (nonStrings.length > 0) {
          push(`${keyPath}.${field}`, `contains non-string entries: ${nonStrings.join(', ')}`);
        }
        const dups = duplicateEntries(def[field]);
        if (dups.length > 0) {
          push(`${keyPath}.${field}`, `duplicate entries: ${dups.join(', ')}`, 'remove duplicates');
        }
      }
    }
  }

  const animations = manifest.animations;
  if (!isPlainObject(animations)) {
    push('animations', 'must be an object with `slots`');
  } else {
    const slots = animations.slots;
    if (!isPlainObject(slots)) {
      push('animations.slots', 'must be an object mapping motion slot id to its definition');
    } else {
      for (const [slotName, slot] of Object.entries(slots)) {
        const keyPath = `animations.slots.${slotName}`;
        if (!isPlainObject(slot)) {
          push(keyPath, 'definition must be an object');
          continue;
        }
        if (typeof slot.url !== 'string' || !slot.url.startsWith('/animations/')) {
          push(`${keyPath}.url`, 'must be a string starting with "/animations/"');
        }
        if (typeof slot.loop !== 'boolean') {
          push(`${keyPath}.loop`, 'must be a boolean');
        }
        if (typeof slot.durationSec !== 'number' || !Number.isFinite(slot.durationSec) || slot.durationSec <= 0) {
          push(`${keyPath}.durationSec`, 'must be a positive finite number of seconds');
        }
        if (!Array.isArray(slot.channels) || slot.channels.length === 0) {
          push(`${keyPath}.channels`, 'must be a non-empty array of skeletal channels');
        } else {
          const unknown = slot.channels.filter((c) => !VALID_SLOT_CHANNELS.includes(c));
          if (unknown.length > 0) {
            push(`${keyPath}.channels`, `unknown skeletal channels: ${unknown.join(', ')}`);
          }
        }
        if (!VALID_POSTURE_CONSTRAINTS.includes(slot.postureConstraint)) {
          push(
            `${keyPath}.postureConstraint`,
            `must be one of: ${VALID_POSTURE_CONSTRAINTS.join(', ')}`,
          );
        }
        if (typeof slot.priority !== 'number' || !Number.isInteger(slot.priority) || slot.priority < 0 || slot.priority > 10) {
          push(`${keyPath}.priority`, 'must be an integer between 0 and 10');
        }
        if (typeof slot.interruptible !== 'boolean') {
          push(`${keyPath}.interruptible`, 'must be a boolean');
        }
        if (slot.recommendedExpressions !== undefined) {
          if (!Array.isArray(slot.recommendedExpressions)) {
            push(`${keyPath}.recommendedExpressions`, 'must be an array when present');
          } else {
            const nonStrings = slot.recommendedExpressions.filter((x) => typeof x !== 'string');
            if (nonStrings.length > 0) {
              push(`${keyPath}.recommendedExpressions`, `contains non-string entries: ${nonStrings.join(', ')}`);
            }
          }
        }
      }
    }
  }

  const choreographies = manifest.choreographies;
  if (!isPlainObject(choreographies)) {
    push('choreographies', 'must be an object mapping combo id to its definition');
  } else {
    for (const [comboName, combo] of Object.entries(choreographies)) {
      const keyPath = `choreographies.${comboName}`;
      if (!isPlainObject(combo)) {
        push(keyPath, 'definition must be an object');
        continue;
      }
      if (typeof combo.label !== 'string' || combo.label.trim() === '') {
        push(`${keyPath}.label`, 'must be a non-empty string');
      }
      if (typeof combo.durationSec !== 'number' || !Number.isFinite(combo.durationSec) || combo.durationSec <= 0) {
        push(`${keyPath}.durationSec`, 'must be a positive finite number of seconds');
      }
      if (!Array.isArray(combo.timeline)) {
        push(`${keyPath}.timeline`, 'must be an array of timeline steps');
      } else {
        combo.timeline.forEach((step, stepIdx) => {
          const stepPath = `${keyPath}.timeline[${stepIdx}]`;
          if (!isPlainObject(step)) {
            push(stepPath, 'step must be an object');
            return;
          }
          if (step.atMs !== undefined && (!Number.isInteger(step.atMs) || step.atMs < 0)) {
            push(`${stepPath}.atMs`, 'must be a non-negative integer when present');
          }
          if (step.expressions !== undefined && !isPlainObject(step.expressions)) {
            push(`${stepPath}.expressions`, 'must be an object mapping expression id to weight when present');
          }
        });
      }
    }
  }

  return problems;
}

/** Reference closure pass: every cross-reference points at a declared item. */
export function referenceClosureProblems(manifest, registry) {
  const problems = [];
  const push = (keyPath, message, fix) =>
    problems.push(`${MANIFEST_PATH}: ${keyPath} — ${message}${fix ? ` — fix: ${fix}` : ''}`);

  if (!isPlainObject(manifest) || !isPlainObject(manifest.expressions)) return problems;

  const presets = new Set(Array.isArray(manifest.expressions.presets) ? manifest.expressions.presets : []);
  const custom = isPlainObject(manifest.expressions.custom) ? manifest.expressions.custom : {};
  const customSet = new Set(Object.keys(custom));
  const slots = isPlainObject(manifest.animations?.slots) ? manifest.animations.slots : {};
  const slotSet = new Set(Object.keys(slots));

  const moodAndCustom = new Set([...presets, ...customSet]);
  const moodCustomAndSlots = new Set([...moodAndCustom, ...slotSet]);

  const protocolEye = new Set(registry.protocol.eyeVfx);
  const protocolHead = new Set(registry.protocol.headVfx);
  const outfitSet = new Set(registry.protocol.outfits);

  const classifyEye = (token) => protocolEye.has(token) || /^Eye[A-Z]/.test(token);

  for (const [name, def] of Object.entries(custom)) {
    if (!isPlainObject(def)) continue;
    for (const field of ['combinableWith', 'mutuallyExclusiveWith']) {
      const refs = Array.isArray(def[field]) ? def[field] : [];
      refs.forEach((ref, idx) => {
        if (typeof ref !== 'string') return;
        if (!moodCustomAndSlots.has(ref)) {
          push(
            `expressions.custom.${name}.${field}[${idx}]`,
            `references undeclared expression/motion slot "${ref}"`,
            'add it to expressions.presets / expressions.custom / animations.slots, or remove the reference',
          );
        }
      });
    }
  }

  for (const [slotName, slot] of Object.entries(slots)) {
    if (!isPlainObject(slot)) continue;
    const refs = Array.isArray(slot.recommendedExpressions) ? slot.recommendedExpressions : [];
    refs.forEach((ref, idx) => {
      if (typeof ref !== 'string') return;
      if (!moodAndCustom.has(ref)) {
        push(
          `animations.slots.${slotName}.recommendedExpressions[${idx}]`,
          `references undeclared expression "${ref}"`,
          'declare it under expressions.presets / expressions.custom, or remove the reference',
        );
      }
    });
  }

  const choreographies = isPlainObject(manifest.choreographies) ? manifest.choreographies : {};
  for (const [comboName, combo] of Object.entries(choreographies)) {
    if (!isPlainObject(combo) || !Array.isArray(combo.timeline)) continue;
    combo.timeline.forEach((step, stepIdx) => {
      if (!isPlainObject(step)) return;
      const stepPath = `choreographies.${comboName}.timeline[${stepIdx}]`;

      if (isPlainObject(step.expressions)) {
        for (const expr of Object.keys(step.expressions)) {
          if (!moodAndCustom.has(expr)) {
            push(
              `${stepPath}.expressions.${expr}`,
              `references undeclared expression "${expr}"`,
              'declare it under expressions.presets / expressions.custom, or remove the reference',
            );
          }
        }
      }
      if (typeof step.vfxEye === 'string' && !classifyEye(step.vfxEye)) {
        push(
          `${stepPath}.vfxEye`,
          `references undeclared eye VFX "${step.vfxEye}"`,
          'use one of the protocol eye VFX set, or declare the Eye* custom channel',
        );
      }
      if (typeof step.vfxHead === 'string' && !protocolHead.has(step.vfxHead)) {
        push(
          `${stepPath}.vfxHead`,
          `references undeclared head VFX "${step.vfxHead}"`,
          `use one of: ${[...protocolHead].join(', ')}`,
        );
      }
      if (typeof step.motion === 'string' && !slotSet.has(step.motion)) {
        push(
          `${stepPath}.motion`,
          `references undeclared motion slot "${step.motion}"`,
          'declare it under animations.slots, or remove the reference',
        );
      }
      if (typeof step.outfitPreset === 'string' && !outfitSet.has(step.outfitPreset)) {
        push(
          `${stepPath}.outfitPreset`,
          `references undeclared outfit preset "${step.outfitPreset}"`,
          `use one of: ${[...outfitSet].join(', ')} (protocol VoiceBodyOutfit enum)`,
        );
      }
    });
  }

  return problems;
}

function setEqual(a, b) {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** Cross-protocol consistency: protocol registries must agree with the manifest. */
export function protocolConsistencyProblems(manifest, registry) {
  const problems = [];
  const push = (source, message, fix) =>
    problems.push(`${source} — ${message}${fix ? ` — fix: ${fix}` : ''}`);

  const { protocol } = registry;
  const presets = new Set(Array.isArray(manifest.expressions?.presets) ? manifest.expressions.presets : []);
  const custom = isPlainObject(manifest.expressions?.custom) ? Object.keys(manifest.expressions.custom) : [];
  const slots = isPlainObject(manifest.animations?.slots) ? Object.keys(manifest.animations.slots) : [];
  const choreographies = isPlainObject(manifest.choreographies) ? Object.keys(manifest.choreographies) : [];

  const protocolMoodsNotInManifest = protocol.presetMoods.filter((m) => !presets.has(m));
  if (protocolMoodsNotInManifest.length > 0) {
    push(
      SOURCE_PATHS.protocolPerformance,
      `DEFAULT_PRESET_MOODS entries missing from manifest presets: ${protocolMoodsNotInManifest.join(', ')}`,
      'add them to expressions.presets or align the protocol constant to the manifest',
    );
  }

  const manifestMoods = [...presets].filter((p) => !NON_MOOD_PRESETS.includes(p));
  if (!setEqual(manifestMoods, protocol.presetMoods)) {
    const extra = manifestMoods.filter((m) => !protocol.presetMoods.includes(m));
    const missing = protocol.presetMoods.filter((m) => !manifestMoods.includes(m));
    push(
      SOURCE_PATHS.protocolPerformance,
      `manifest mood subset differs from DEFAULT_PRESET_MOODS (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'align the protocol mood constant with expressions.presets (excluding phoneme/blink presets)',
    );
  }

  if (!setEqual(slots, protocol.motionSlots)) {
    const extra = slots.filter((s) => !protocol.motionSlots.includes(s));
    const missing = protocol.motionSlots.filter((s) => !slots.includes(s));
    push(
      SOURCE_PATHS.protocolPerformance,
      `manifest slots differ from DEFAULT_MOTION_SLOTS (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'align DEFAULT_MOTION_SLOTS with animations.slots, or reconcile the manifest',
    );
  }

  if (!setEqual(choreographies, protocol.choreographies)) {
    const extra = choreographies.filter((c) => !protocol.choreographies.includes(c));
    const missing = protocol.choreographies.filter((c) => !choreographies.includes(c));
    push(
      SOURCE_PATHS.protocolPerformance,
      `manifest choreographies differ from DEFAULT_CHOREOGRAPHIES (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'align DEFAULT_CHOREOGRAPHIES with choreographies, or reconcile the manifest',
    );
  }

  const customSet = new Set(custom);
  const eyeNotInCustom = protocol.eyeVfx.filter((v) => !customSet.has(v));
  if (eyeNotInCustom.length > 0) {
    push(
      SOURCE_PATHS.protocolPerformance,
      `PERFORMANCE_EYE_VFX_SET entries missing from manifest custom: ${eyeNotInCustom.join(', ')}`,
      'declare the eye VFX under expressions.custom, or remove it from the protocol set',
    );
  }
  const headNotInCustom = protocol.headVfx.filter((v) => !customSet.has(v));
  if (headNotInCustom.length > 0) {
    push(
      SOURCE_PATHS.protocolPerformance,
      `PERFORMANCE_HEAD_VFX_SET entries missing from manifest custom: ${headNotInCustom.join(', ')}`,
      'declare the head VFX under expressions.custom, or remove it from the protocol set',
    );
  }

  return problems;
}

/** Cross-client consistency: fixed channels, alias table, combos and VRMA files. */
export function clientConsistencyProblems(manifest, registry, io = {}) {
  const problems = [];
  const exists = io?.exists ?? ((absPath) => fs.existsSync(absPath));
  const readJson = io?.readJson ?? ((absPath) => JSON.parse(readTextFile(absPath)));
  const push = (source, message, fix) =>
    problems.push(`${source} — ${message}${fix ? ` — fix: ${fix}` : ''}`);

  const { client, protocol } = registry;
  const custom = isPlainObject(manifest.expressions?.custom) ? manifest.expressions.custom : {};
  const customNames = Object.keys(custom);
  const customSet = new Set(customNames);
  const slots = isPlainObject(manifest.animations?.slots) ? manifest.animations.slots : {};
  const choreographies = isPlainObject(manifest.choreographies) ? Object.keys(manifest.choreographies) : [];

  if (client.maxCustomSlots !== null && customNames.length > client.maxCustomSlots) {
    push(
      SOURCE_PATHS.clientExpressionMapper,
      `custom expression count ${customNames.length} exceeds MAX_CUSTOM_EXPRESSION_SLOTS=${client.maxCustomSlots}`,
      'reduce the custom bank below the capacity, or raise the capacity deliberately',
    );
  }

  const missingFixedChannels = client.customChannels.filter((ch) => !customSet.has(ch));
  if (missingFixedChannels.length > 0) {
    push(
      SOURCE_PATHS.clientTypes,
      `fixed custom channels missing from manifest custom: ${missingFixedChannels.join(', ')}`,
      'declare them under expressions.custom (the pipeline preallocates fixed slots for these channels)',
    );
  }

  if (!setEqual(client.channelAliasKeys, client.customChannels)) {
    const extra = client.channelAliasKeys.filter((k) => !client.customChannels.includes(k));
    const missing = client.customChannels.filter((k) => !client.channelAliasKeys.includes(k));
    push(
      SOURCE_PATHS.clientExpressionMapper,
      `CUSTOM_CHANNEL_ALIASES keys differ from CUSTOM_EXPRESSION_CHANNELS (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'keep the alias table aligned with the fixed custom channel list',
    );
  }

  if (!setEqual(client.comboPresetIds, choreographies)) {
    const extra = client.comboPresetIds.filter((c) => !choreographies.includes(c));
    const missing = choreographies.filter((c) => !client.comboPresetIds.includes(c));
    push(
      SOURCE_PATHS.clientChoreography,
      `engine CHOREOGRAPHY_PRESETS ids differ from manifest choreographies (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'register the combo in the engine preset table or remove it from the manifest',
    );
  }
  if (!setEqual(client.engineComboKeys, choreographies)) {
    const extra = client.engineComboKeys.filter((c) => !choreographies.includes(c));
    const missing = choreographies.filter((c) => !client.engineComboKeys.includes(c));
    push(
      SOURCE_PATHS.clientChoreography,
      `engine VOICE_COMBO_PRESETS keys differ from manifest choreographies (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'register the combo in VOICE_COMBO_PRESETS or remove it from the manifest',
    );
  }

  // VRMA files referenced by the manifest must exist on disk.
  for (const [slotName, slot] of Object.entries(slots)) {
    if (!isPlainObject(slot) || typeof slot.url !== 'string') continue;
    const rel = slot.url.replace(/^\//, '');
    const abs = path.resolve(io?.repoRoot ?? process.cwd(), 'apps/client/public', rel);
    if (!exists(abs)) {
      push(
        MANIFEST_PATH,
        `animations.slots.${slotName}.url "${slot.url}" has no VRMA file on disk`,
        `add apps/client/public/${rel} or fix the slot url`,
      );
    }
  }

  // The bundled animation manifest must declare the same slot set.
  const animManifestAbs = path.resolve(io?.repoRoot ?? process.cwd(), ANIMATION_MANIFEST_PATH);
  if (exists(animManifestAbs)) {
    let animManifest;
    try {
      animManifest = readJson(animManifestAbs);
    } catch (err) {
      push(ANIMATION_MANIFEST_PATH, `unparseable animation manifest: ${err instanceof Error ? err.message : String(err)}`);
      animManifest = null;
    }
    if (animManifest && isPlainObject(animManifest.slots)) {
      const animSlots = Object.keys(animManifest.slots);
      if (!setEqual(animSlots, Object.keys(slots))) {
        const extra = animSlots.filter((s) => !Object.keys(slots).includes(s));
        const missing = Object.keys(slots).filter((s) => !animSlots.includes(s));
        push(
          ANIMATION_MANIFEST_PATH,
          `animation manifest slots differ from capabilities manifest (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
          'keep /animations/manifest.json slot keys aligned with animations.slots',
        );
      }
    }
  } else {
    push(ANIMATION_MANIFEST_PATH, 'animation manifest file missing on disk', 'restore apps/client/public/animations/manifest.json');
  }

  // Protocol/engine VFX sets must not drift apart.
  if (!setEqual(protocol.eyeVfx, client.eyeVfx)) {
    push(
      `${SOURCE_PATHS.protocolPerformance} vs ${SOURCE_PATHS.clientTypes}`,
      `protocol eye VFX set differs from client VFX_EYE_EXPRESSIONS`,
      'align the two eye VFX registries',
    );
  }
  if (!setEqual(protocol.headVfx, client.headVfx)) {
    push(
      `${SOURCE_PATHS.protocolPerformance} vs ${SOURCE_PATHS.clientTypes}`,
      `protocol head VFX set differs from client VFX_HEAD_EXPRESSIONS`,
      'align the two head VFX registries',
    );
  }

  return problems;
}

/** Gateway consistency: combo fallback mood keys, posture motion sets and VFX sets. */
export function gatewayConsistencyProblems(manifest, registry) {
  const problems = [];
  const push = (source, message, fix) =>
    problems.push(`${source} — ${message}${fix ? ` — fix: ${fix}` : ''}`);

  const { gateway, protocol } = registry;
  const custom = isPlainObject(manifest.expressions?.custom) ? manifest.expressions.custom : {};
  const customSet = new Set(Object.keys(custom));
  const presets = new Set(Array.isArray(manifest.expressions?.presets) ? manifest.expressions.presets : []);
  const moodAndCustom = new Set([...presets, ...customSet]);
  const slots = isPlainObject(manifest.animations?.slots) ? Object.keys(manifest.animations.slots) : [];
  const choreographies = isPlainObject(manifest.choreographies) ? Object.keys(manifest.choreographies) : [];

  if (!setEqual(gateway.comboFallbackKeys, choreographies)) {
    const extra = gateway.comboFallbackKeys.filter((c) => !choreographies.includes(c));
    const missing = choreographies.filter((c) => !gateway.comboFallbackKeys.includes(c));
    push(
      SOURCE_PATHS.gatewayGuard,
      `COMBO_FALLBACK_MOOD keys differ from manifest choreographies (extra: ${extra.join(', ') || '—'}; missing: ${missing.join(', ') || '—'})`,
      'register the combo fallback mood in COMBO_FALLBACK_MOOD or remove it from the manifest',
    );
  }

  for (const [combo, fallbackMood] of gateway.comboFallbackEntries) {
    if (!moodAndCustom.has(fallbackMood)) {
      push(
        SOURCE_PATHS.gatewayGuard,
        `COMBO_FALLBACK_MOOD.${combo} resolves to undeclared expression "${fallbackMood}"`,
        'use a preset/custom expression, or declare the expression in the manifest',
      );
    }
  }

  const standingUnknown = gateway.standingOnly.filter((m) => !slots.includes(m));
  if (standingUnknown.length > 0) {
    push(
      SOURCE_PATHS.gatewayGuard,
      `STANDING_ONLY_MOTIONS references undeclared slots: ${standingUnknown.join(', ')}`,
      'declare the slot in animations.slots or drop it from the gateway standing-only set',
    );
  }
  const sitUnknown = gateway.sitOnly.filter((m) => !slots.includes(m));
  if (sitUnknown.length > 0) {
    push(
      SOURCE_PATHS.gatewayGuard,
      `SIT_ONLY_MOTIONS references undeclared slots: ${sitUnknown.join(', ')}`,
      'declare the slot in animations.slots or drop it from the gateway sit-only set',
    );
  }

  if (!setEqual(gateway.standingOnly, ['walk', 'trip_recover', 'cheer_jump'])) {
    push(
      SOURCE_PATHS.gatewayGuard,
      `STANDING_ONLY_MOTIONS drifted from the engine posture set [walk, trip_recover, cheer_jump]`,
      'align the gateway standing-only motion set with the choreography engine',
    );
  }
  if (!setEqual(gateway.sitOnly, ['sit_idle', 'typing_desk'])) {
    push(
      SOURCE_PATHS.gatewayGuard,
      `SIT_ONLY_MOTIONS drifted from the engine posture set [sit_idle, typing_desk]`,
      'align the gateway sit-only motion set with the choreography engine',
    );
  }

  if (!setEqual(gateway.eyeVfx, protocol.eyeVfx)) {
    push(
      `${SOURCE_PATHS.gatewayGuard} vs ${SOURCE_PATHS.protocolPerformance}`,
      `gateway EYE_VFX_SET differs from protocol PERFORMANCE_EYE_VFX_SET`,
      'align the two eye VFX registries',
    );
  }
  if (!setEqual(gateway.headVfx, protocol.headVfx)) {
    push(
      `${SOURCE_PATHS.gatewayGuard} vs ${SOURCE_PATHS.protocolPerformance}`,
      `gateway HEAD_VFX_SET differs from protocol PERFORMANCE_HEAD_VFX_SET`,
      'align the two head VFX registries',
    );
  }

  return problems;
}

/** Run every validation pass against the real repository; returns all problems. */
export function collectCapabilityProblems(repoRoot, io = {}) {
  const manifestAbs = path.resolve(repoRoot, MANIFEST_PATH);
  const read = io?.readTextFile ?? readTextFile;
  if (!fs.existsSync(manifestAbs)) {
    return [`${MANIFEST_PATH}: capabilities manifest file missing on disk`];
  }
  const { manifest, error } = parseManifest(read(manifestAbs));
  if (error) {
    return [`${MANIFEST_PATH}: invalid JSON — ${error}`];
  }

  const { registry, problems: registryProblems } = loadRegistryContext(repoRoot, io);

  return [
    ...registryProblems,
    ...structureProblems(manifest),
    ...referenceClosureProblems(manifest, registry),
    ...protocolConsistencyProblems(manifest, registry),
    ...clientConsistencyProblems(manifest, registry, { ...io, repoRoot }),
    ...gatewayConsistencyProblems(manifest, registry),
  ];
}

function main() {
  const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const problems = collectCapabilityProblems(repoRoot);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(`\ncapabilities check failed: ${problems.length} problem(s)`);
    process.exit(1);
  }
  console.log('capabilities check ok: manifest registries consistent with protocol, client and gateway');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
