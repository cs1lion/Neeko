import {
  ACCESSORY_VARIANT_IDS,
  HAIR_MODES,
  LIGHT_PRESET_IDS,
  SHADING_MODES,
  resolveLabConfig,
  type AccessoryVariantId,
  type CameraId,
  type ExperimentDefinition,
  type LabConfigInput,
} from './config.js';

const HAIR_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'back_bust',
  'hair_macro',
];

const HAIR_SIDECAR_EXTRAS: readonly CameraId[] = ['three_quarter', 'hair_macro'];

const BASELINE_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'back_bust',
  'full_front',
  'full_34',
  'full_back',
  'hair_macro',
  'accessory_head',
  'accessory_torso',
];

const ACCESSORY_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'back_bust',
  'accessory_head',
  'accessory_torso',
];

const LIGHTING_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'back_bust',
  'accessory_head',
  'hair_macro',
];

const SHADING_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'hair_macro',
  'accessory_head',
];

const COLOR_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'hair_macro',
  'accessory_head',
];

const ALL_BUST_AND_FULL_CAMERAS: readonly CameraId[] = [
  'front_bust',
  'three_quarter',
  'side_left',
  'side_right',
  'back_bust',
  'full_front',
  'full_34',
  'full_back',
  'hair_macro',
  'accessory_head',
  'accessory_torso',
];

const COLOR_VARIANTS: ReadonlyArray<{
  id: string;
  description: string;
  override: LabConfigInput['renderer'];
}> = [
  { id: 'baseline', description: 'AgX exposure 0.98 + bloom/CAS/SMAA/vignette ON, anisotropy 8', override: {} },
  {
    id: 'bloom_off',
    description: 'Baseline with post-processing bloom disabled',
    override: { bloomEnabled: false },
  },
  { id: 'cas_off', description: 'Baseline with CAS sharpening disabled', override: { casEnabled: false } },
  { id: 'smaa_off', description: 'Baseline with SMAA disabled', override: { smaaEnabled: false } },
  {
    id: 'neutral',
    description: 'Khronos Neutral tone mapping (exposure 0.98)',
    override: { toneMapping: 'Neutral' },
  },
  { id: 'aces', description: 'ACES Filmic tone mapping (exposure 0.98)', override: { toneMapping: 'ACES' } },
  {
    id: 'agx_exp108',
    description: 'AgX tone mapping with exposure raised to 1.08',
    override: { exposure: 1.08 },
  },
  {
    id: 'anisotropy_1',
    description: 'Baseline with texture anisotropy lowered to 1x',
    override: { anisotropy: 1 },
  },
  {
    id: 'anisotropy_8',
    description: 'Baseline with texture anisotropy explicitly at 8x',
    override: { anisotropy: 8 },
  },
];

const COMBINED_V1: LabConfigInput = {
  hair: { mode: 'flow_dual_color' },
  accessory: { mode: 'stylized_v1' },
  lighting: { preset: 'layered_v1' },
  shading: { mode: 'soft_profile' },
};

const COMBINED_V1_CALIBRATED: LabConfigInput = {
  hair: {
    mode: 'flow_dual_color',
    lobe1: { strength: 0.6 },
    lobe2: { strength: 0.18 },
    colorRimStrength: 0.26,
  },
  accessory: {
    mode: 'stylized_v1',
    crystalTranslucencyStrength: 1.0,
  },
  lighting: {
    preset: 'layered_v1',
    key: { intensity: 1.25 },
  },
  shading: { mode: 'soft_profile' },
};

const COMBINED_ABLATIONS: ReadonlyArray<{
  id: string;
  description: string;
  override: LabConfigInput;
}> = [
  {
    id: 'no_hair',
    description: 'combined_v1 ablation combined_no_hair (hair baseline)',
    override: { hair: { mode: 'baseline' } },
  },
  {
    id: 'no_acc',
    description: 'combined_v1 ablation combined_no_acc (accessories baseline)',
    override: { accessory: { mode: 'baseline' } },
  },
  {
    id: 'no_light',
    description: 'combined_v1 ablation combined_no_light (lighting baseline instead of layered_v1)',
    override: { lighting: { preset: 'baseline' } },
  },
  {
    id: 'no_shade',
    description: 'combined_v1 ablation combined_no_shade (stock MToon shading instead of soft_profile)',
    override: { shading: { mode: 'stock' } },
  },
];

function makeExperiment(
  suite: string,
  id: string,
  description: string,
  input: LabConfigInput,
): ExperimentDefinition {
  const config = resolveLabConfig({ ...input, experimentId: id });
  return { id, suite, description, config };
}

function buildExperiments(): ExperimentDefinition[] {
  const out: ExperimentDefinition[] = [];

  /* ------------------------------- baseline ------------------------------- */
  for (const camera of BASELINE_CAMERAS) {
    out.push(
      makeExperiment(
        'baseline',
        `baseline__${camera}`,
        `Production baseline (relaxed pose, dark stage, baseline lights/materials/post) — ${camera}`,
        { camera },
      ),
    );
  }
  for (const bg of ['light', 'loft'] as const) {
    for (const camera of ['front_bust', 'three_quarter'] as const satisfies readonly CameraId[]) {
      out.push(
        makeExperiment(
          'baseline',
          `baseline__bg_${bg}__${camera}`,
          `Production baseline with ${bg} backdrop/floor only (lights/IBL/materials unchanged) — ${camera}`,
          { camera, lighting: { bg } },
        ),
      );
    }
  }

  /* --------------------------------- hair --------------------------------- */
  for (const mode of HAIR_MODES) {
    for (const camera of HAIR_CAMERAS) {
      out.push(
        makeExperiment(
          'hair',
          `hair__${mode}__${camera}`,
          `Hair mode "${mode}" under baseline lights — ${camera}`,
          { camera, hair: { mode } },
        ),
      );
    }
  }
  for (const camera of HAIR_SIDECAR_EXTRAS) {
    out.push(
      makeExperiment(
        'hair',
        `hair__flow_dual_color_backlit__${camera}`,
        `flow_dual_color hair under backlit light preset — ${camera}`,
        { camera, hair: { mode: 'flow_dual_color' }, lighting: { preset: 'backlit' } },
      ),
    );
  }
  for (const camera of ['front_bust', 'three_quarter'] as const satisfies readonly CameraId[]) {
    out.push(
      makeExperiment(
        'hair',
        `hair__flow_dual_color_lightbg__${camera}`,
        `flow_dual_color hair on light backdrop (lights unchanged) — ${camera}`,
        { camera, hair: { mode: 'flow_dual_color' }, lighting: { bg: 'light' } },
      ),
    );
  }

  /* ------------------------------- accessory ------------------------------ */
  const singleRoleOverrides: Readonly<Record<string, LabConfigInput['accessory']>> = {
    metal_only: { mode: 'stylized_v1', metal: true, crystal: false, ribbon: false, crystalResin: false },
    crystal_only: { mode: 'stylized_v1', metal: false, crystal: true, ribbon: false, crystalResin: false },
    ribbon_only: { mode: 'stylized_v1', metal: false, crystal: false, ribbon: true, crystalResin: false },
    crystal_resin: { mode: 'stylized_v1', metal: false, crystal: true, ribbon: false, crystalResin: true },
  };
  for (const variant of ACCESSORY_VARIANT_IDS) {
    for (const camera of ACCESSORY_CAMERAS) {
      const accessoryOverride: LabConfigInput['accessory'] =
        variant === 'baseline'
          ? { mode: 'baseline' }
          : variant === 'stylized_v1'
            ? { mode: 'stylized_v1', metal: true, crystal: true, ribbon: true, crystalResin: false }
            : singleRoleOverrides[variant];
      const description =
        variant === 'crystal_resin'
          ? `Accessory crystal resin treatment (softer highlight, reduced fresnel/translucency) — ${camera}`
          : `Accessory treatment "${variant}" (other cloth unchanged) — ${camera}`;
      out.push(
        makeExperiment('accessory', `accessory__${variant}__${camera}`, description, {
          camera,
          accessory: accessoryOverride,
        }),
      );
    }
  }
  // Ribbons (Spring_04_ribbons) hang behind the skirt/jacket and are only
  // visible from the back / three-quarter-back; add dedicated back views so
  // the ribbon clone treatment can be compared in the matrix.
  const ribbonBackVariants: ReadonlyArray<{ variant: AccessoryVariantId; camera: CameraId }> = [
    { variant: 'baseline', camera: 'full_back' },
    { variant: 'stylized_v1', camera: 'full_back' },
    { variant: 'ribbon_only', camera: 'full_back' },
    { variant: 'baseline', camera: 'full_34' },
    { variant: 'stylized_v1', camera: 'full_34' },
    { variant: 'ribbon_only', camera: 'full_34' },
  ];
  for (const { variant, camera } of ribbonBackVariants) {
    const accessoryOverride: LabConfigInput['accessory'] =
      variant === 'baseline'
        ? { mode: 'baseline' }
        : variant === 'stylized_v1'
          ? { mode: 'stylized_v1', metal: true, crystal: true, ribbon: true, crystalResin: false }
          : singleRoleOverrides['ribbon_only']!;
    out.push(
      makeExperiment(
        'accessory',
        `accessory__${variant}__${camera}`,
        `Ribbon-visible back view: accessory treatment "${variant}" — ${camera}`,
        { camera, accessory: accessoryOverride },
      ),
    );
  }
  for (const variant of ['baseline', 'stylized_v1'] as const) {
    for (const camera of ['three_quarter', 'accessory_head'] as const satisfies readonly CameraId[]) {
      out.push(
        makeExperiment(
          'accessory',
          `accessory__${variant}_backlit__${camera}`,
          `Accessories "${variant}" under backlit light preset — ${camera}`,
          {
            camera,
            accessory:
              variant === 'baseline'
                ? { mode: 'baseline' }
                : { mode: 'stylized_v1', metal: true, crystal: true, ribbon: true, crystalResin: false },
            lighting: { preset: 'backlit' },
          },
        ),
      );
    }
    out.push(
      makeExperiment(
        'accessory',
        `accessory__${variant}_lightbg__front_bust`,
        `Accessories "${variant}" on light backdrop (lights unchanged) — front_bust`,
        {
          camera: 'front_bust',
          accessory:
            variant === 'baseline'
              ? { mode: 'baseline' }
              : { mode: 'stylized_v1', metal: true, crystal: true, ribbon: true, crystalResin: false },
          lighting: { bg: 'light' },
        },
      ),
    );
  }

  /* ------------------------------- lighting ------------------------------- */
  for (const preset of LIGHT_PRESET_IDS) {
    if (preset === 'custom') continue;
    for (const camera of LIGHTING_CAMERAS) {
      out.push(
        makeExperiment(
          'lighting',
          `lighting__${preset}__${camera}`,
          `Lighting preset "${preset}" with baseline materials/shading — ${camera}`,
          { camera, lighting: { preset } },
        ),
      );
    }
  }

  /* -------------------------------- shading ------------------------------- */
  for (const mode of SHADING_MODES) {
    for (const camera of SHADING_CAMERAS) {
      out.push(
        makeExperiment(
          'shading',
          `shading__${mode}__${camera}`,
          `Shading strategy "${mode}" under baseline lights/materials — ${camera}`,
          { camera, shading: { mode } },
        ),
      );
    }
  }

  /* --------------------------------- color -------------------------------- */
  for (const variant of COLOR_VARIANTS) {
    for (const camera of COLOR_CAMERAS) {
      out.push(
        makeExperiment(
          'color',
          `color__${variant.id}__${camera}`,
          `${variant.description} — ${camera}`,
          { camera, renderer: variant.override },
        ),
      );
    }
  }

  /* ------------------------------- combined ------------------------------- */
  for (const camera of ALL_BUST_AND_FULL_CAMERAS) {
    out.push(
      makeExperiment(
        'combined',
        `combined__v1__${camera}`,
        `combined_v1 = flow_dual_color hair + stylized_v1 accessories + layered_v1 light + soft_profile shading — ${camera}`,
        { ...COMBINED_V1, camera },
      ),
    );
  }
  for (const camera of ['front_bust', 'three_quarter', 'hair_macro'] as const satisfies readonly CameraId[]) {
    out.push(
      makeExperiment(
        'combined',
        `combined__v1_backlit__${camera}`,
        `combined_v1 with backlit key/rim lighting — ${camera}`,
        { ...COMBINED_V1, camera, lighting: { preset: 'backlit' } },
      ),
    );
  }
  for (const bg of ['light', 'loft'] as const) {
    for (const camera of ['front_bust', 'three_quarter'] as const satisfies readonly CameraId[]) {
      out.push(
        makeExperiment(
          'combined',
          `combined__v1_${bg}bg__${camera}`,
          `combined_v1 on ${bg} clean backdrop/floor (lights unchanged) — ${camera}`,
          { ...COMBINED_V1, camera, lighting: { preset: 'layered_v1', bg } },
        ),
      );
    }
  }
  for (const ablation of COMBINED_ABLATIONS) {
    for (const camera of ['three_quarter', 'hair_macro', 'accessory_head'] as const satisfies readonly CameraId[]) {
      out.push(
        makeExperiment(
          'combined',
          `combined__${ablation.id}__${camera}`,
          `${ablation.description} — ${camera}`,
          { ...COMBINED_V1, ...ablation.override, camera },
        ),
      );
    }
  }
  for (const camera of ['three_quarter', 'hair_macro', 'accessory_head'] as const satisfies readonly CameraId[]) {
    out.push(
      makeExperiment(
        'combined',
        `combined__v2__${camera}`,
        `combined_v2 = combined_v1 with soft_highkey light preset — ${camera}`,
        { ...COMBINED_V1, camera, lighting: { preset: 'soft_highkey' } },
      ),
    );
  }

  /* ------------------------------ calibration ----------------------------- */
  for (const [tag, exposure] of [
    ['exp105', 1.05],
    ['exp107', 1.07],
    ['exp110', 1.1],
  ] as const) {
    for (const camera of COLOR_CAMERAS) {
      out.push(
        makeExperiment(
          'calibration',
          `calibration__neutral_${tag}__${camera}`,
          `Khronos Neutral tone mapping at matched exposure ${exposure} — ${camera}`,
          { camera, renderer: { toneMapping: 'Neutral', exposure } },
        ),
      );
    }
  }
  const calFullCameras: readonly CameraId[] = [
    'front_bust',
    'three_quarter',
    'side_left',
    'back_bust',
    'hair_macro',
    'accessory_head',
    'accessory_torso',
    'full_back',
  ];
  const calCoreCameras: readonly CameraId[] = [
    'front_bust',
    'three_quarter',
    'hair_macro',
    'accessory_head',
    'accessory_torso',
    'full_back',
  ];
  for (const camera of calFullCameras) {
    out.push(
      makeExperiment(
        'calibration',
        `calibration__v1_cal_agx__${camera}`,
        `Calibrated combined_v1 (hair 0.75x, key 1.25, crystal backlit 1.0) under AgX 0.98 — ${camera}`,
        { ...COMBINED_V1_CALIBRATED, camera },
      ),
    );
  }
  for (const camera of calCoreCameras) {
    out.push(
      makeExperiment(
        'calibration',
        `calibration__v1_cal_aces__${camera}`,
        `Calibrated combined_v1 under ACES 0.98 — ${camera}`,
        { ...COMBINED_V1_CALIBRATED, camera, renderer: { toneMapping: 'ACES', exposure: 0.98 } },
      ),
    );
    out.push(
      makeExperiment(
        'calibration',
        `calibration__v1_cal_neutral107__${camera}`,
        `Calibrated combined_v1 under Neutral 1.07 — ${camera}`,
        { ...COMBINED_V1_CALIBRATED, camera, renderer: { toneMapping: 'Neutral', exposure: 1.07 } },
      ),
    );
  }
  for (const camera of ['three_quarter', 'accessory_head'] as const satisfies readonly CameraId[]) {
    out.push(
      makeExperiment(
        'calibration',
        `calibration__v1_cal_backlit_agx__${camera}`,
        `Calibrated combined_v1 under backlit + AgX 0.98 (crystal translucency 1.0) — ${camera}`,
        { ...COMBINED_V1_CALIBRATED, camera, lighting: { preset: 'backlit' } },
      ),
    );
    out.push(
      makeExperiment(
        'calibration',
        `calibration__v1_cal_backlit_aces__${camera}`,
        `Calibrated combined_v1 under backlit + ACES 0.98 — ${camera}`,
        {
          ...COMBINED_V1_CALIBRATED,
          camera,
          lighting: { preset: 'backlit' },
          renderer: { toneMapping: 'ACES', exposure: 0.98 },
        },
      ),
    );
  }
  for (const bg of ['light', 'loft'] as const) {
    for (const camera of ['front_bust', 'three_quarter'] as const satisfies readonly CameraId[]) {
      out.push(
        makeExperiment(
          'calibration',
          `calibration__v1_cal_aces_${bg}bg__${camera}`,
          `Calibrated combined_v1 under ACES 0.98 on ${bg} backdrop — ${camera}`,
          {
            ...COMBINED_V1_CALIBRATED,
            camera,
            lighting: { preset: 'layered_v1', key: { intensity: 1.25 }, bg },
            renderer: { toneMapping: 'ACES', exposure: 0.98 },
          },
        ),
      );
    }
  }

  /* ------------------------------ diagnostics ----------------------------- */
  out.push(
    makeExperiment(
      'diagnostics',
      'diagnostics__qa_hair_closeup',
      'Baseline with the legacy qa_g3 hair_closeup camera (relaxed pose) for baseline-match verification',
      { camera: 'qa_hair_closeup' },
    ),
  );
  out.push(
    makeExperiment(
      'diagnostics',
      'diagnostics__qa_hair_closeup_spec0',
      'Legacy qa_g3 hair_closeup camera (relaxed pose) with production hair spec scaled to 0 (hair mode off)',
      { camera: 'qa_hair_closeup', hair: { mode: 'off' } },
    ),
  );
  out.push(
    makeExperiment(
      'diagnostics',
      'diagnostics__material_id__three_quarter',
      'Baseline three-quarter view used for the flat unlit role-ID mask pass',
      { camera: 'three_quarter' },
    ),
  );
  out.push(
    makeExperiment(
      'diagnostics',
      'diagnostics__restore_baseline',
      'Baseline three-quarter view placed last in a capture run to verify exact state restoration after all experimental modes',
      { camera: 'three_quarter' },
    ),
  );

  return out;
}

export const EXPERIMENTS: readonly ExperimentDefinition[] = buildExperiments();
export const EXPERIMENT_BY_ID: ReadonlyMap<string, ExperimentDefinition> = new Map(
  EXPERIMENTS.map((exp) => [exp.id, exp]),
);
export const EXPERIMENT_SUITES: readonly string[] = [...new Set(EXPERIMENTS.map((exp) => exp.suite))];

const EXPERIMENT_ALIASES: ReadonlyMap<string, string> = (() => {
  const aliases = new Map<string, string>();
  const cameras = ['three_quarter', 'hair_macro', 'accessory_head'] as const;
  for (const short of ['no_hair', 'no_acc', 'no_light', 'no_shade']) {
    for (const camera of cameras) {
      const canonical = `combined__${short}__${camera}`;
      aliases.set(`combined__combined_${short}__${camera}`, canonical);
      aliases.set(`combined_${short}__${camera}`, canonical);
    }
  }
  return aliases;
})();

export function resolveExperimentId(id: string): string | null {
  if (EXPERIMENT_BY_ID.has(id)) return id;
  return EXPERIMENT_ALIASES.get(id) ?? null;
}

export function experimentCountsBySuite(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const exp of EXPERIMENTS) counts[exp.suite] = (counts[exp.suite] ?? 0) + 1;
  return counts;
}
