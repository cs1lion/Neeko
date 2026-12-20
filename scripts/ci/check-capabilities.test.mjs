import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clientConsistencyProblems,
  collectCapabilityProblems,
  extractNumber,
  extractRecordEntries,
  extractStringArray,
  gatewayConsistencyProblems,
  loadRegistryContext,
  protocolConsistencyProblems,
  referenceClosureProblems,
  structureProblems,
} from './check-capabilities.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SOURCE = loadRegistryContext(REPO_ROOT);
const REGISTRY = SOURCE.registry;

// ---------------------------------------------------------------------------
// Fixture: a minimal valid manifest mirroring the checked-in v2.4.0 inventory
// (14 presets, 16 custom, 37 slots, 5 combos). Mutations in the tests start
// from this baseline so each rule fires against a real-shaped document.
// ---------------------------------------------------------------------------

const FIXTURE_PRESETS = [
  'neutral',
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
  'blink',
  'blinkLeft',
  'blinkRight',
];

const FIXTURE_CUSTOM = [
  'blush',
  'pout',
  'smirk',
  'star_eyes',
  'dark_eyes',
  'spiral_eyes',
  'vfx_anger',
  'vfx_question',
  'vfx_bulb',
  'CatSmile',
  'WinkTongue',
  'TongueOut',
  'EyeDilate',
  'EyeShrink',
  'EyeSquint',
  'EyeCross',
];

const FIXTURE_SLOTS = [
  'idle',
  'walk',
  'sit_idle',
  'wave',
  'stretch',
  'hands_on_hips',
  'trip_recover',
  'peek',
  'thinking_chin',
  'typing_desk',
  'adjust_glasses',
  'shy_fidget',
  'cheer_jump',
  'sleepy_nod',
  'head_pat_happy',
  'cheek_poke_shy',
  'eureka_point',
  'cat_ear_pose',
];

const FIXTURE_COMBOS = [
  'tsundere_retort',
  'eureka_flash',
  'blank_out',
  'flustered_intern',
  'off_duty_ritual',
];

function buildFixtureManifest() {
  const slots = {};
  for (const name of FIXTURE_SLOTS) {
    slots[name] = {
      url: `/animations/${name}.vrma`,
      loop: true,
      durationSec: 2,
      channels: ['lowerBody', 'torsoSpine', 'leftArm', 'rightArm', 'headGaze'],
      postureConstraint: 'any',
      priority: 1,
      interruptible: true,
      recommendedExpressions: ['neutral'],
    };
  }
  const custom = {};
  for (const name of FIXTURE_CUSTOM) {
    custom[name] = { description: `fixture ${name}`, combinableWith: ['neutral'] };
  }
  return {
    version: '2.4.0',
    expressions: {
      presets: [...FIXTURE_PRESETS],
      custom,
    },
    animations: { slots },
    choreographies: {
      tsundere_retort: {
        label: '傲娇反驳',
        durationSec: 3.8,
        timeline: [
          { atMs: 80, expressions: { pout: 1, blush: 0.9 } },
          { atMs: 150, motion: 'hands_on_hips', vfxHead: 'vfx_anger' },
        ],
      },
      eureka_flash: {
        label: '灵光一闪',
        durationSec: 4.2,
        timeline: [
          { atMs: 0, vfxEye: 'star_eyes', expressions: { happy: 0.65 } },
          { atMs: 150, motion: 'wave' },
        ],
      },
      blank_out: {
        label: '呆滞卡壳',
        durationSec: 3.6,
        timeline: [{ atMs: 0, vfxEye: 'spiral_eyes' }],
      },
      flustered_intern: {
        label: '慌张实习生',
        durationSec: 3.2,
        timeline: [{ atMs: 50, motion: 'trip_recover' }],
      },
      off_duty_ritual: {
        label: '一键下班仪式',
        durationSec: 3.4,
        timeline: [{ atMs: 0, outfitPreset: 'off_duty', expressions: { relaxed: 0.75 } }],
      },
    },
  };
}

function fixtureIo(slotNames, options = {}) {
  return {
    repoRoot: REPO_ROOT,
    exists: (abs) => {
      if (options.missingSlot && abs.includes(`${options.missingSlot}.vrma`)) return false;
      return true;
    },
    readJson: () => ({ slots: Object.fromEntries(slotNames.map((s) => [s, {}])) }),
    readTextFile: (abs) => fs.readFileSync(abs, 'utf8'),
  };
}

function expectProblem(problems, matcher) {
  assert.ok(
    problems.some((p) => matcher.test(p)),
    `expected a problem matching ${matcher}, got:\n${problems.join('\n') || '(none)'}`,
  );
}

describe('real repository gate', () => {
  it('collects no problems against the checked-in manifest', () => {
    const problems = collectCapabilityProblems(REPO_ROOT);
    assert.deepEqual(problems, []);
  });

  it('CLI entrypoint exits 0', () => {
    const script = path.join(REPO_ROOT, 'scripts', 'ci', 'check-capabilities.mjs');
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  });
});

describe('source extractors read real constants', () => {
  const performanceSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'packages/protocol/src/performance.ts'),
    'utf8',
  );
  const guardSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/gateway/src/voice/voice-action-guard.ts'),
    'utf8',
  );
  const mapperSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/client/src/engine/expression-mapper.ts'),
    'utf8',
  );

  it('extracts the 39 protocol motion slots', () => {
    assert.equal(extractStringArray(performanceSrc, 'DEFAULT_MOTION_SLOTS').length, 39);
  });

  it('extracts the 5 combo fallback mood entries', () => {
    assert.deepEqual(extractRecordEntries(guardSrc, 'COMBO_FALLBACK_MOOD'), [
      ['tsundere_retort', 'pout'],
      ['eureka_flash', 'happy'],
      ['blank_out', 'surprised'],
      ['flustered_intern', 'surprised'],
      ['off_duty_ritual', 'relaxed'],
    ]);
  });

  it('extracts MAX_CUSTOM_EXPRESSION_SLOTS=16', () => {
    assert.equal(extractNumber(mapperSrc, 'MAX_CUSTOM_EXPRESSION_SLOTS'), 16);
  });
});

describe('structure pass', () => {
  it('accepts the baseline fixture', () => {
    assert.deepEqual(structureProblems(buildFixtureManifest()), []);
  });

  it('flags a non-string version', () => {
    const manifest = buildFixtureManifest();
    manifest.version = 2.4;
    expectProblem(structureProblems(manifest), /version/);
  });

  it('flags presets that are not an array', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.presets = { neutral: true };
    expectProblem(structureProblems(manifest), /expressions\.presets/);
  });

  it('flags combinableWith that is not an array', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.custom.blush.combinableWith = 'pout';
    expectProblem(structureProblems(manifest), /combinableWith/);
  });

  it('flags an unknown postureConstraint', () => {
    const manifest = buildFixtureManifest();
    manifest.animations.slots.walk.postureConstraint = 'crouch_only';
    expectProblem(structureProblems(manifest), /postureConstraint/);
  });

  it('flags timeline expressions that are not an object', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.eureka_flash.timeline[0].expressions = ['happy'];
    expectProblem(structureProblems(manifest), /expressions/);
  });
});

describe('reference closure pass', () => {
  it('flags an unknown combinableWith reference', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.custom.blush.combinableWith = ['not_declared_expression'];
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /combinableWith/);
  });

  it('flags an unknown mutuallyExclusiveWith reference', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.custom.star_eyes.mutuallyExclusiveWith = ['not_declared_expression'];
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /mutuallyExclusiveWith/);
  });

  it('flags an unknown recommendedExpression reference', () => {
    const manifest = buildFixtureManifest();
    manifest.animations.slots.idle.recommendedExpressions = ['not_declared_expression'];
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /recommendedExpressions/);
  });

  it('flags an unknown timeline expression key', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.eureka_flash.timeline[0].expressions = { not_declared_expression: 0.65 };
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /expressions\.not_declared_expression/);
  });

  it('flags an unknown vfxEye reference', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.blank_out.timeline[0].vfxEye = 'laser_eyes';
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /vfxEye/);
  });

  it('flags an unknown vfxHead reference', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.tsundere_retort.timeline[1].vfxHead = 'vfx_missing';
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /vfxHead/);
  });

  it('flags an unknown timeline motion reference', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.eureka_flash.timeline[1].motion = 'moonwalk';
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /motion/);
  });

  it('flags an unknown outfitPreset reference', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.off_duty_ritual.timeline[0].outfitPreset = 'swimsuit';
    expectProblem(referenceClosureProblems(manifest, REGISTRY), /outfitPreset/);
  });

  it('still passes when every reference resolves', () => {
    assert.deepEqual(referenceClosureProblems(buildFixtureManifest(), REGISTRY), []);
  });
});

describe('protocol consistency pass', () => {
  it('flags an extra motion slot not in DEFAULT_MOTION_SLOTS', () => {
    const manifest = buildFixtureManifest();
    manifest.animations.slots.moonwalk = manifest.animations.slots.idle;
    expectProblem(protocolConsistencyProblems(manifest, REGISTRY), /moonwalk/);
  });

  it('flags a protocol mood missing from manifest presets', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.presets = manifest.expressions.presets.filter((p) => p !== 'surprised');
    expectProblem(protocolConsistencyProblems(manifest, REGISTRY), /surprised/);
  });

  it('flags an extra choreography not in DEFAULT_CHOREOGRAPHIES', () => {
    const manifest = buildFixtureManifest();
    manifest.choreographies.custom_reaction = manifest.choreographies.blank_out;
    expectProblem(protocolConsistencyProblems(manifest, REGISTRY), /custom_reaction/);
  });
});

describe('client consistency pass', () => {
  it('flags a fixed custom channel missing from the manifest', () => {
    const manifest = buildFixtureManifest();
    delete manifest.expressions.custom.CatSmile;
    expectProblem(clientConsistencyProblems(manifest, REGISTRY, fixtureIo(FIXTURE_SLOTS)), /CatSmile/);
  });

  it('flags the custom bank exceeding MAX_CUSTOM_EXPRESSION_SLOTS', () => {
    const manifest = buildFixtureManifest();
    manifest.expressions.custom.extra_slot_a = { description: 'overflow' };
    manifest.expressions.custom.extra_slot_b = { description: 'overflow' };
    expectProblem(
      clientConsistencyProblems(manifest, REGISTRY, fixtureIo(FIXTURE_SLOTS)),
      /MAX_CUSTOM_EXPRESSION_SLOTS/,
    );
  });

  it('flags a slot whose VRMA file is missing on disk', () => {
    const manifest = buildFixtureManifest();
    const problems = clientConsistencyProblems(
      manifest,
      REGISTRY,
      fixtureIo(FIXTURE_SLOTS, { missingSlot: 'trip_recover' }),
    );
    expectProblem(problems, /trip_recover\.vrma/);
  });

  it('flags animation manifest slot drift against the capabilities manifest', () => {
    const manifest = buildFixtureManifest();
    const drifterSlots = FIXTURE_SLOTS.filter((s) => s !== 'peek');
    const problems = clientConsistencyProblems(manifest, REGISTRY, fixtureIo(drifterSlots));
    expectProblem(problems, /peek/);
  });
});

describe('gateway consistency pass', () => {
  function registryWith(patch) {
    const cloned = structuredClone(REGISTRY);
    Object.assign(cloned.gateway, patch);
    return cloned;
  }

  it('flags COMBO_FALLBACK_MOOD keys drifting from manifest choreographies', () => {
    const manifest = buildFixtureManifest();
    const registry = registryWith({ comboFallbackKeys: ['tsundere_retort', 'eureka_flash', 'blank_out', 'off_duty_ritual'] });
    expectProblem(gatewayConsistencyProblems(manifest, registry), /flustered_intern/);
  });

  it('flags STANDING_ONLY_MOTIONS referencing an undeclared slot', () => {
    const manifest = buildFixtureManifest();
    const registry = registryWith({ standingOnly: ['walk', 'trip_recover', 'cheer_jump', 'moonwalk'] });
    expectProblem(gatewayConsistencyProblems(manifest, registry), /moonwalk/);
  });

  it('flags a combo fallback mood that resolves to an undeclared expression', () => {
    const manifest = buildFixtureManifest();
    const registry = registryWith({
      comboFallbackEntries: [['tsundere_retort', 'pout'], ['eureka_flash', 'happy'], ['blank_out', 'surprised'], ['flustered_intern', 'surprised'], ['off_duty_ritual', 'not_declared_expression']],
    });
    expectProblem(gatewayConsistencyProblems(manifest, registry), /not_declared_expression/);
  });
});

describe('hygiene: new scripts contain no personal paths or control characters', () => {
  const cases = [
    { file: 'check-capabilities.mjs', requireShebang: true },
    { file: 'check-capabilities.test.mjs', requireShebang: false },
  ];
  for (const { file, requireShebang } of cases) {
    it(`${file} is clean`, () => {
      const text = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'ci', file), 'utf8');
      if (requireShebang) assert.match(text, /^#!\/usr\/bin\/env node/);
      assert.doesNotMatch(text, /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/);
      assert.doesNotMatch(text, /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/);
    });
  }
});
