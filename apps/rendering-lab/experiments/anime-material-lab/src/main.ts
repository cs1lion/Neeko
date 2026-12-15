import { cloneLabConfig, type CameraId, type LabConfigInput } from './config.js';
import { EXPERIMENTS, EXPERIMENT_SUITES, experimentCountsBySuite } from './experiments.js';
import type { Role } from './roles.js';
import {
  AnimeMaterialLab,
  LAB_HEIGHT,
  LAB_WIDTH,
  type LabCapture,
  type LabState,
  type SceneDiagnostics,
} from './scene-lab.js';

export interface AnimeLabExperimentListItem {
  readonly id: string;
  readonly suite: string;
  readonly description: string;
  readonly config: LabState['config'];
}

export interface AnimeLabApi {
  readonly ready: Promise<void>;
  listExperiments(): AnimeLabExperimentListItem[];
  applyExperiment(idOrConfig: string | LabConfigInput): Promise<LabState>;
  capture(): Promise<LabCapture>;
  renderMaterialId(cameraId?: CameraId): string;
  setIsolation(role: Role | null): Promise<void>;
  getSceneDiagnostics(): SceneDiagnostics;
}

declare global {
  interface Window {
    __animeLab?: AnimeLabApi & { bootError?: string | null };
  }
}

const canvas = document.getElementById('lab-canvas');
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('Missing #lab-canvas element');
}
const selectEl = document.getElementById('experiment-select') as HTMLSelectElement | null;
const applyButton = document.getElementById('apply-button') as HTMLButtonElement | null;
const statusEl = document.getElementById('status-text');
const experimentEl = document.getElementById('experiment-text');
const telemetryEl = document.getElementById('telemetry-text');
const diagnosticsEl = document.getElementById('diagnostics-text');

let lab: AnimeMaterialLab | null = null;

function requireLab(): AnimeMaterialLab {
  if (!lab) throw new Error('Anime Material Lab is not ready yet');
  return lab;
}

let resolveReady!: () => void;
let rejectReady!: (reason: unknown) => void;
const ready = new Promise<void>((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});
// Avoid an unhandled rejection warning if init fails before a caller awaits `ready`.
void ready.catch(() => {});

const api: AnimeLabApi & { bootError?: string | null } = {
  ready,
  listExperiments: () =>
    EXPERIMENTS.map((exp) => ({
      id: exp.id,
      suite: exp.suite,
      description: exp.description,
      config: cloneLabConfig(exp.config),
    })),
  applyExperiment: async (idOrConfig) => {
    const state = await requireLab().applyExperiment(idOrConfig);
    updateUiForState(state);
    return state;
  },
  capture: () => requireLab().capture(),
  renderMaterialId: (cameraId) => requireLab().renderMaterialId(cameraId),
  setIsolation: async (role) => {
    await requireLab().setIsolation(role);
  },
  getSceneDiagnostics: () => requireLab().getSceneDiagnostics(),
  bootError: null,
};
window.__animeLab = api;

function buildExperimentSelect(): void {
  if (!selectEl) return;
  selectEl.innerHTML = '';
  for (const suite of EXPERIMENT_SUITES) {
    const group = document.createElement('optgroup');
    group.label = `${suite} (${EXPERIMENTS.filter((e) => e.suite === suite).length})`;
    for (const exp of EXPERIMENTS.filter((e) => e.suite === suite)) {
      const opt = document.createElement('option');
      opt.value = exp.id;
      opt.textContent = exp.id;
      opt.title = exp.description;
      group.appendChild(opt);
    }
    selectEl.appendChild(group);
  }
  selectEl.value = 'baseline__three_quarter';
}

function updateUiForState(state: LabState): void {
  if (statusEl) statusEl.textContent = 'Ready';
  if (experimentEl) {
    experimentEl.textContent = state.experimentId ?? '(custom config)';
  }
  if (telemetryEl) {
    const tel = lab?.getTelemetry();
    telemetryEl.textContent = tel
      ? `DC ${tel.drawCalls} · Tris ${tel.triangles.toLocaleString('en-US')} · ${tel.frameMs.toFixed(1)} ms · ${tel.renderMode}`
      : '—';
  }
  if (selectEl && state.experimentId) selectEl.value = state.experimentId;
}

function updateDiagnosticsPanel(): void {
  if (!diagnosticsEl || !lab) return;
  try {
    const diag = lab.getSceneDiagnostics();
    const compact = {
      experiments: experimentCountsBySuite(),
      model: diag.model,
      roleCounts: Object.fromEntries(
        Object.entries(diag.meshRoles.byRole).map(([role, data]) => [
          role,
          { meshes: data.meshes, primitives: data.primitives, triangles: data.triangles },
        ]),
      ),
      meshCount: diag.meshRoles.meshCount,
      surfacePrimitives: diag.meshRoles.primitiveCount,
      materialSlots: diag.meshRoles.materialSlotCount,
      outlineSlots: diag.meshRoles.outlineSlotCount,
      ribbons: diag.ribbons,
      shader: {
        attachedCount: diag.shader.attachedCount,
        skippedOutlineCount: diag.shader.skippedOutlineCount,
        injectionFailures: diag.shader.injectionFailures,
      },
      hairAssets: diag.hairAssets,
      renderer: diag.renderer,
      shaderErrors: diag.shaderErrors,
    };
    diagnosticsEl.textContent = JSON.stringify(compact, null, 2);
  } catch (err) {
    diagnosticsEl.textContent = err instanceof Error ? err.message : String(err);
  }
}

async function boot(): Promise<void> {
  buildExperimentSelect();
  if (statusEl) statusEl.textContent = 'Loading neeko.vrm + materials…';
  try {
    lab = await AnimeMaterialLab.create(canvas as HTMLCanvasElement);
    updateUiForState(lab.getState());
    updateDiagnosticsPanel();
    console.info(
      `[anime-material-lab] ready: ${LAB_WIDTH}x${LAB_HEIGHT}, experiments=${EXPERIMENTS.length}`,
    );
    resolveReady();
  } catch (err) {
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
    api.bootError = message;
    if (statusEl) statusEl.textContent = `Boot failed: ${message}`;
    console.error('[anime-material-lab] boot failed:', err);
    rejectReady(err instanceof Error ? err : new Error(String(err)));
  }
}

if (selectEl) {
  selectEl.addEventListener('change', () => {
    if (applyButton) applyButton.disabled = false;
  });
}
if (applyButton) {
  applyButton.addEventListener('click', () => {
    if (!selectEl) return;
    void api.applyExperiment(selectEl.value).catch((err) => {
      console.error('[anime-material-lab] apply failed:', err);
      if (statusEl) statusEl.textContent = `Apply failed: ${err instanceof Error ? err.message : String(err)}`;
    });
  });
}

void boot();
