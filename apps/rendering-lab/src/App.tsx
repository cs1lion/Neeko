import {
  DEFAULT_EYE_SHADER_CONFIG,
  LOOKDEV_LIGHTING_MATRIX,
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  NEEKO_G4_ANIME_PROFILE,
  NEEKO_G7_ANIME_PROFILE,
  parseRenderingProfile,
  serializeRenderingProfile,
  TONE_MAPPING_EXPOSURE,
  type EyeShaderConfig,
  type LookDevFovPreset,
  type LookDevLightingPreset,
  type LookDevToneMappingMode,
  type LookDevViewMode,
  type RenderingProfile,
} from '@neeko/rendering-core';
import type { LabPoseMode } from '@neeko/vrm-adapter';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { CAMERA_PRESETS, type CameraPresetId } from './camera-presets.js';
import {
  appendLightingPreset,
  appendProfileSlot,
  createSavedLightingPreset,
  createSavedProfileSlot,
  LIGHTING_PRESETS_STORAGE_KEY,
  parseLightingPresetList,
  parseProfileSlotList,
  PROFILE_SLOTS_STORAGE_KEY,
  readStorageItem,
  serializeLightingPresetList,
  serializeProfileSlotList,
  writeStorageItem,
  type SavedLightingPreset,
  type SavedProfileSlot,
} from './lab-presets.js';
import {
  buildMaterialInspectorRows,
  diffRenderingProfiles,
  type ProfileDiffEntry,
} from './material-inspector.js';
import {
  LabViewport,
  type LabModelInspection,
  type LabModelSource,
  type LabTelemetrySnapshot,
  type LabViewportHandle,
} from './LabViewport.js';

const EXPRESSION_PRESETS = [
  { key: 'neutral', label: 'Neutral' },
  { key: 'happy', label: 'Happy' },
  { key: 'blink', label: 'Blink' },
  { key: 'aa', label: 'Mouth Aa' },
  { key: 'sad', label: 'Sad' },
  { key: 'angry', label: 'Angry' },
  { key: 'surprised', label: 'Surprised' },
] as const;

const FOV_PRESETS: readonly LookDevFovPreset[] = [28, 34, 45];
const TONE_MAPPING_OPTIONS: readonly LookDevToneMappingMode[] = ['AgX', 'Neutral', 'ACES'];
const VIEW_MODE_OPTIONS: readonly { readonly id: LookDevViewMode; readonly label: string }[] = [
  { id: 'normal', label: 'Normal' },
  { id: 'unlit', label: 'Unlit' },
  { id: 'silhouette', label: 'Silhouette' },
];
const LIGHTING_PRESET_OPTIONS: readonly {
  readonly id: LookDevLightingPreset;
  readonly label: string;
}[] = [
  { id: 'default', label: '基线' },
  { id: 'studio', label: LOOKDEV_LIGHTING_MATRIX.studio.label },
  { id: 'sunset_room', label: LOOKDEV_LIGHTING_MATRIX.sunset_room.label },
  { id: 'night_lamp', label: LOOKDEV_LIGHTING_MATRIX.night_lamp.label },
];

type ViewportFrameMode = 'desktop' | 'mobile_390x844';

interface AbSnapshot {
  readonly profile: RenderingProfile;
  readonly lightingPreset: LookDevLightingPreset;
  readonly faceReceiveShadow: boolean;
}

function createInitialExpressions(): Record<string, number> {
  return {
    neutral: 0,
    happy: 0,
    blink: 0,
    aa: 0,
    sad: 0,
    angry: 0,
    surprised: 0,
  };
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const viewportRef = useRef<LabViewportHandle | null>(null);
  const vrmInputRef = useRef<HTMLInputElement | null>(null);
  const profileInputRef = useRef<HTMLInputElement | null>(null);

  const [frameMode, setFrameMode] = useState<ViewportFrameMode>('desktop');
  const [modelSource, setModelSource] = useState<LabModelSource>({ kind: 'default', nonce: 0 });
  const [profile, setProfile] = useState<RenderingProfile>(NEEKO_BASELINE_PROFILE);
  const [lightingPreset, setLightingPreset] = useState<LookDevLightingPreset>('default');
  const [viewMode, setViewMode] = useState<LookDevViewMode>('normal');
  const [faceReceiveShadow, setFaceReceiveShadow] = useState(true);
  const [turntableAutoSpin, setTurntableAutoSpin] = useState(false);

  const [activePreset, setActivePreset] = useState<CameraPresetId>('front_full');
  const [presetRequestSeq, setPresetRequestSeq] = useState(0);
  const [fovOverride, setFovOverride] = useState<LookDevFovPreset | null>(null);
  const [expressionWeights, setExpressionWeights] = useState<Record<string, number>>(
    createInitialExpressions,
  );
  const [poseMode, setPoseMode] = useState<LabPoseMode>('t_pose');
  const [headYawDeg, setHeadYawDeg] = useState(0);
  const [headPitchDeg, setHeadPitchDeg] = useState(0);

  const [abBaseline, setAbBaseline] = useState<AbSnapshot | null>(null);
  const [abShowingBaseline, setAbShowingBaseline] = useState(false);
  const abLiveRef = useRef<AbSnapshot | null>(null);
  const [savedLighting, setSavedLighting] = useState<SavedLightingPreset[]>(() =>
    parseLightingPresetList(readStorageItem(LIGHTING_PRESETS_STORAGE_KEY)),
  );
  const [savedProfiles, setSavedProfiles] = useState<SavedProfileSlot[]>(() =>
    parseProfileSlotList(readStorageItem(PROFILE_SLOTS_STORAGE_KEY)),
  );

  const [telemetry, setTelemetry] = useState<LabTelemetrySnapshot>({
    fps: 0,
    drawCalls: 0,
    triangles: 0,
  });
  const [inspection, setInspection] = useState<LabModelInspection | null>(null);
  const [modelStatus, setModelStatus] = useState<{ loading: boolean; error: string | null }>({
    loading: true,
    error: null,
  });
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isDraggingVrm, setIsDraggingVrm] = useState(false);

  const showNotice = useCallback((message: string) => {
    setToastMessage(message);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  const handleSelectPreset = useCallback((presetId: CameraPresetId) => {
    setActivePreset(presetId);
    setPresetRequestSeq((seq) => seq + 1);
  }, []);

  const handleResetDefaultModel = useCallback(() => {
    setModelSource((prev) => ({ kind: 'default', nonce: prev.nonce + 1 }));
  }, []);

  const handleVrmFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.vrm')) {
        showNotice('请选择 .vrm 格式的角色模型文件');
        return;
      }
      setModelSource((prev) => ({ kind: 'file', file, nonce: prev.nonce + 1 }));
    },
    [showNotice],
  );

  const handleVrmInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      handleVrmFile(event.target.files?.[0]);
      event.target.value = '';
    },
    [handleVrmFile],
  );

  const handleViewportDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingVrm(true);
  }, []);

  const handleViewportDragLeave = useCallback(() => {
    setIsDraggingVrm(false);
  }, []);

  const handleViewportDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDraggingVrm(false);
      handleVrmFile(event.dataTransfer.files?.[0]);
    },
    [handleVrmFile],
  );

  const handleCaptureScreenshot = useCallback(() => {
    const dataUrl = viewportRef.current?.captureScreenshot();
    if (!dataUrl) {
      showNotice('当前视口尚未就绪，无法截图');
      return;
    }
    const modelSlug = (inspection?.name ?? 'model').replace(/[^a-zA-Z0-9_-]/g, '_');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `rendering-lab_${modelSlug}_${activePreset}.png`;
    link.click();
    showNotice('已导出无损 PNG 截图');
  }, [activePreset, inspection?.name, showNotice]);

  const handleExportProfile = useCallback(() => {
    const json = serializeRenderingProfile(profile);
    downloadTextFile(`${profile.name || 'rendering-profile'}.json`, json, 'application/json');
    showNotice('已导出 RenderingProfile JSON');
  }, [profile, showNotice]);

  const handleImportProfileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseRenderingProfile(text);
        setProfile(parsed);
        showNotice(`已导入 Profile: ${parsed.name}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Profile JSON 校验失败';
        showNotice(`导入失败: ${message}`);
      }
    },
    [showNotice],
  );

  const updateKeyLight = useCallback(
    (patch: Partial<RenderingProfile['lighting']['keyLight']>) => {
      setProfile((prev) => ({
        ...prev,
        lighting: {
          ...prev.lighting,
          keyLight: { ...prev.lighting.keyLight, ...patch },
        },
      }));
    },
    [],
  );

  const updateIbl = useCallback((patch: Partial<RenderingProfile['lighting']['ibl']>) => {
    setProfile((prev) => ({
      ...prev,
      lighting: {
        ...prev.lighting,
        ibl: { ...prev.lighting.ibl, ...patch },
      },
    }));
  }, []);

  const updateFaceSdf = useCallback(
    (patch: Partial<RenderingProfile['materialRules']['celExtension']['faceSdf']>) => {
      setProfile((prev) => ({
        ...prev,
        materialRules: {
          ...prev.materialRules,
          celExtension: {
            ...prev.materialRules.celExtension,
            faceSdf: {
              ...prev.materialRules.celExtension.faceSdf,
              ...patch,
            },
          },
        },
      }));
    },
    [],
  );

  const updateHairSpecScale = useCallback((hairSpecScale: number) => {
    setProfile((prev) => ({
      ...prev,
      materialRules: {
        ...prev.materialRules,
        celExtension: {
          ...prev.materialRules.celExtension,
          hairSpecScale,
        },
      },
    }));
  }, []);

  const updateEyeShader = useCallback((patch: Partial<EyeShaderConfig>) => {
    setProfile((prev) => ({
      ...prev,
      materialRules: {
        ...prev.materialRules,
        celExtension: {
          ...prev.materialRules.celExtension,
          eyeShader: {
            ...(prev.materialRules.celExtension.eyeShader ?? DEFAULT_EYE_SHADER_CONFIG),
            ...patch,
          },
        },
      },
    }));
  }, []);

  const updateMtoonTuning = useCallback(
    (patch: Partial<RenderingProfile['materialRules']['mtoonTuning']>) => {
      setProfile((prev) => ({
        ...prev,
        materialRules: {
          ...prev.materialRules,
          mtoonTuning: { ...prev.materialRules.mtoonTuning, ...patch },
        },
      }));
    },
    [],
  );

  const updateToneMapping = useCallback((toneMapping: LookDevToneMappingMode) => {
    setProfile((prev) => ({
      ...prev,
      renderer: {
        ...prev.renderer,
        toneMapping,
        exposure: TONE_MAPPING_EXPOSURE[toneMapping],
      },
    }));
  }, []);

  const toggleBloom = useCallback((enabled: boolean) => {
    setProfile((prev) => ({
      ...prev,
      postProcessing: {
        ...prev.postProcessing,
        bloom: { ...prev.postProcessing.bloom, enabled },
      },
    }));
  }, []);

  const toggleBloomGuard = useCallback((enabled: boolean) => {
    setProfile((prev) => ({
      ...prev,
      postProcessing: {
        ...prev.postProcessing,
        bloomGuard: { ...prev.postProcessing.bloomGuard, enabled },
      },
    }));
  }, []);

  const handleExpressionChange = useCallback((key: string, value: number) => {
    setExpressionWeights((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleResetExpressions = useCallback(() => {
    setExpressionWeights(createInitialExpressions());
  }, []);

  const handleResetPose = useCallback(() => {
    setPoseMode('t_pose');
    setHeadYawDeg(0);
    setHeadPitchDeg(0);
  }, []);

  const snapshotCurrentRenderState = useCallback(
    (): AbSnapshot => ({ profile, lightingPreset, faceReceiveShadow }),
    [profile, lightingPreset, faceReceiveShadow],
  );

  const handleSetAbBaseline = useCallback(() => {
    if (abShowingBaseline) {
      showNotice('当前正在显示 Before(A)，请先切回 After(B) 再记录');
      return;
    }
    setAbBaseline(snapshotCurrentRenderState());
    showNotice('已记录 Before (A) 基准');
  }, [abShowingBaseline, showNotice, snapshotCurrentRenderState]);

  const handleToggleAb = useCallback(() => {
    if (!abBaseline) {
      showNotice('请先点击「记录 Before(A)」');
      return;
    }
    if (abShowingBaseline) {
      const live = abLiveRef.current;
      if (live) {
        setProfile(live.profile);
        setLightingPreset(live.lightingPreset);
        setFaceReceiveShadow(live.faceReceiveShadow);
      }
      abLiveRef.current = null;
      setAbShowingBaseline(false);
      showNotice('已切回 After (B) 当前参数');
    } else {
      abLiveRef.current = snapshotCurrentRenderState();
      setProfile(abBaseline.profile);
      setLightingPreset(abBaseline.lightingPreset);
      setFaceReceiveShadow(abBaseline.faceReceiveShadow);
      setAbShowingBaseline(true);
      showNotice('正在显示 Before (A) 基准');
    }
  }, [abBaseline, abShowingBaseline, showNotice, snapshotCurrentRenderState]);

  const handleClearAb = useCallback(() => {
    if (abShowingBaseline) {
      const live = abLiveRef.current;
      if (live) {
        setProfile(live.profile);
        setLightingPreset(live.lightingPreset);
        setFaceReceiveShadow(live.faceReceiveShadow);
      }
      abLiveRef.current = null;
      setAbShowingBaseline(false);
    }
    setAbBaseline(null);
    showNotice('已清除 A/B 对比基准');
  }, [abShowingBaseline, showNotice]);

  const handleSaveLightingPreset = useCallback(() => {
    const preset = createSavedLightingPreset(
      `灯光 ${savedLighting.length + 1}`,
      profile.lighting,
      faceReceiveShadow,
      { lightingPreset },
    );
    setSavedLighting((prev) => {
      const updated = appendLightingPreset(prev, preset);
      writeStorageItem(LIGHTING_PRESETS_STORAGE_KEY, serializeLightingPresetList(updated));
      return updated;
    });
    showNotice('已保存当前灯光预设到本地');
  }, [faceReceiveShadow, lightingPreset, profile.lighting, savedLighting.length, showNotice]);

  const handleApplyLightingPreset = useCallback(
    (preset: SavedLightingPreset) => {
      setProfile((prev) => ({
        ...prev,
        lighting: JSON.parse(JSON.stringify(preset.lighting)) as RenderingProfile['lighting'],
      }));
      setLightingPreset(preset.lightingPreset);
      setFaceReceiveShadow(preset.faceReceiveShadow);
      showNotice(`已加载灯光预设: ${preset.name}`);
    },
    [showNotice],
  );

  const handleDeleteLightingPreset = useCallback((id: string) => {
    setSavedLighting((prev) => {
      const updated = prev.filter((item) => item.id !== id);
      writeStorageItem(LIGHTING_PRESETS_STORAGE_KEY, serializeLightingPresetList(updated));
      return updated;
    });
  }, []);

  const handleSaveProfileSlot = useCallback(() => {
    const slot = createSavedProfileSlot(profile);
    setSavedProfiles((prev) => {
      const updated = appendProfileSlot(prev, slot);
      writeStorageItem(PROFILE_SLOTS_STORAGE_KEY, serializeProfileSlotList(updated));
      return updated;
    });
    showNotice(`已保存 Profile 槽位: ${slot.name}`);
  }, [profile, showNotice]);

  const handleApplyProfileSlot = useCallback(
    (slot: SavedProfileSlot) => {
      setProfile(slot.profile);
      showNotice(`已加载 Profile 槽位: ${slot.name}`);
    },
    [showNotice],
  );

  const handleDeleteProfileSlot = useCallback((id: string) => {
    setSavedProfiles((prev) => {
      const updated = prev.filter((item) => item.id !== id);
      writeStorageItem(PROFILE_SLOTS_STORAGE_KEY, serializeProfileSlotList(updated));
      return updated;
    });
  }, []);

  const materialInspectorRows = useMemo(
    () => buildMaterialInspectorRows(inspection?.materialRows ?? []),
    [inspection],
  );
  const baselineDiff: readonly ProfileDiffEntry[] = useMemo(
    () => diffRenderingProfiles(NEEKO_BASELINE_PROFILE, profile),
    [profile],
  );
  const abDiff: readonly ProfileDiffEntry[] = useMemo(() => {
    if (!abBaseline) return [];
    const live: AbSnapshot | null = abShowingBaseline
      ? abLiveRef.current
      : { profile, lightingPreset, faceReceiveShadow };
    if (!live) return [];
    return diffRenderingProfiles(
      {
        profile: abBaseline.profile,
        lightingPreset: abBaseline.lightingPreset,
        faceReceiveShadow: abBaseline.faceReceiveShadow,
      },
      { profile: live.profile, lightingPreset: live.lightingPreset, faceReceiveShadow: live.faceReceiveShadow },
    );
  }, [abBaseline, abShowingBaseline, faceReceiveShadow, lightingPreset, profile]);

  const availableExpressionSet = new Set(inspection?.structure.expressions.names ?? []);
  const hairSpecScale = profile.materialRules.celExtension.hairSpecScale ?? 1;
  const mtoonTuning = profile.materialRules.mtoonTuning;
  const eyeShader = profile.materialRules.celExtension.eyeShader ?? DEFAULT_EYE_SHADER_CONFIG;
  const faceMaskStrength = profile.materialRules.celExtension.faceSdf.maskStrength ?? 0.7;
  const faceBangShadowStrength = profile.materialRules.celExtension.faceSdf.bangShadowStrength ?? 0.42;

  return (
    <div className="flex h-screen w-screen flex-col bg-[#0d1018] text-slate-100">
      {/* Hidden file inputs */}
      <input
        ref={vrmInputRef}
        type="file"
        accept=".vrm"
        className="hidden"
        onChange={handleVrmInputChange}
      />
      <input
        ref={profileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleImportProfileChange}
      />

      {/* Top Status & Action Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800/90 bg-[#111521] px-4">
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold tracking-wide text-indigo-300">
            Neeko Rendering Lab
          </span>
          <span className="rounded bg-slate-800/90 px-2 py-0.5 text-xs text-slate-300">
            {inspection?.name ?? 'neeko.vrm'}
          </span>
          <div className="ml-2 flex items-center rounded-md border border-slate-700/80 bg-slate-900/80 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFrameMode('desktop')}
              className={`rounded px-2 py-0.5 transition ${
                frameMode === 'desktop'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              桌面全屏
            </button>
            <button
              type="button"
              onClick={() => setFrameMode('mobile_390x844')}
              className={`rounded px-2 py-0.5 transition ${
                frameMode === 'mobile_390x844'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              390×844 竖屏
            </button>
          </div>
        </div>

        {/* Live Telemetry + Export/Import Actions */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-3 rounded-md border border-slate-800 bg-[#0b0e16] px-3 py-1 font-mono text-xs">
            <span>
              <span className="text-slate-500">FPS </span>
              <span className="text-emerald-400">{telemetry.fps}</span>
            </span>
            <span>
              <span className="text-slate-500">DC </span>
              <span className="text-sky-400">{telemetry.drawCalls}</span>
            </span>
            <span>
              <span className="text-slate-500">Tris </span>
              <span className="text-amber-300">{telemetry.triangles.toLocaleString()}</span>
            </span>
          </div>

          <button
            type="button"
            onClick={handleSetAbBaseline}
            className="rounded-md border border-emerald-600/60 bg-emerald-950/60 px-2.5 py-1 text-xs text-emerald-200 transition hover:bg-emerald-900/70"
          >
            记录 Before(A)
          </button>
          <button
            type="button"
            onClick={handleToggleAb}
            className={`rounded-md border px-2.5 py-1 text-xs transition ${
              abShowingBaseline
                ? 'border-amber-400 bg-amber-600/35 text-amber-100 hover:bg-amber-600/50'
                : 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {abShowingBaseline ? '显示 After(B)' : '显示 Before(A)'}
          </button>
          {abBaseline && (
            <button
              type="button"
              onClick={handleClearAb}
              className="rounded-md border border-slate-700 bg-slate-900/80 px-1.5 py-1 text-xs text-slate-400 transition hover:text-slate-200"
              title="清除 A/B 对比基准"
            >
              ×A/B
            </button>
          )}
          <button
            type="button"
            onClick={handleCaptureScreenshot}
            className="rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-indigo-500"
          >
            截图 PNG
          </button>
          <button
            type="button"
            onClick={handleExportProfile}
            className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-slate-700"
          >
            导出 Profile JSON
          </button>
          <button
            type="button"
            onClick={() => profileInputRef.current?.click()}
            className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-slate-700"
          >
            导入 Profile JSON
          </button>
        </div>
      </header>

      {/* Main Split Layout: Pure Viewport + Right Tech-Art Console */}
      <div className="flex min-h-0 flex-1">
        {/* Left/Center Pure Viewport */}
        <main
          className="relative flex min-w-0 flex-1 items-center justify-center overflow-auto bg-[#090c12]"
          onDragOver={handleViewportDragOver}
          onDragLeave={handleViewportDragLeave}
          onDrop={handleViewportDrop}
        >
          {abBaseline && (
            <div
              className={`pointer-events-none absolute top-3 right-3 z-10 rounded-md border px-2.5 py-1 font-mono text-[11px] shadow-lg ${
                abShowingBaseline
                  ? 'border-amber-400/70 bg-amber-950/85 text-amber-200'
                  : 'border-emerald-400/50 bg-emerald-950/85 text-emerald-200'
              }`}
            >
              A/B 对比 · 当前 {abShowingBaseline ? 'Before (A)' : 'After (B)'}
              {abDiff.length > 0 ? ` · ${abDiff.length} 项差异` : ' · 无差异'}
            </div>
          )}
          <div
            className={
              frameMode === 'desktop'
                ? 'relative h-full w-full'
                : 'relative h-[844px] w-[390px] shrink-0 overflow-hidden rounded-[24px] border-2 border-slate-700/90 shadow-2xl shadow-black/70'
            }
          >
            <LabViewport
              ref={viewportRef}
              modelSource={modelSource}
              profile={profile}
              lightingPreset={lightingPreset}
              viewMode={viewMode}
              faceReceiveShadow={faceReceiveShadow}
              turntableAutoSpin={turntableAutoSpin}
              activePreset={activePreset}
              presetRequestSeq={presetRequestSeq}
              fovOverride={fovOverride}
              expressionWeights={expressionWeights}
              poseMode={poseMode}
              headYawDeg={headYawDeg}
              headPitchDeg={headPitchDeg}
              onTelemetry={setTelemetry}
              onModelLoaded={setInspection}
              onModelStatus={setModelStatus}
            />

            {frameMode === 'mobile_390x844' && (
              <div className="pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                390 × 844 Reference
              </div>
            )}
          </div>

          {/* Drag-and-drop overlay */}
          {isDraggingVrm && (
            <div className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-950/50 text-sm font-medium text-indigo-200 backdrop-blur-xs">
              松开即可加载本地 .vrm 角色模型
            </div>
          )}

          {/* Model loading / error status overlay */}
          {modelStatus.loading && (
            <div className="pointer-events-none absolute bottom-4 left-4 rounded-md border border-slate-700/80 bg-[#111521]/90 px-3 py-1.5 text-xs text-slate-200">
              正在加载并归一化 VRM 模型…
            </div>
          )}
          {modelStatus.error && (
            <div className="absolute bottom-4 left-4 max-w-md rounded-md border border-rose-500/50 bg-rose-950/85 px-3 py-2 text-xs text-rose-100">
              {modelStatus.error}
            </div>
          )}

          {/* Ephemeral action toast */}
          {toastMessage && (
            <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-md border border-indigo-400/40 bg-[#131829]/95 px-3.5 py-1.5 text-xs text-indigo-100 shadow-lg">
              {toastMessage}
            </div>
          )}
        </main>

        {/* Right Technical Art Console */}
        <aside className="lab-scroll flex w-[360px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-slate-800/90 bg-[#111521] p-3.5 text-xs">
          {/* Section 1: Model & Structure Inspection */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-200">模型加载与结构分析</h2>
              {inspection && (
                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                  VRM {inspection.structure.metaVersion === '0' ? '0.x' : '1.0'}
                </span>
              )}
            </div>

            <div className="mb-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleResetDefaultModel}
                className="rounded border border-slate-700 bg-slate-800/90 px-2 py-1.5 text-slate-200 transition hover:bg-slate-700"
              >
                重置默认 Neeko
              </button>
              <button
                type="button"
                onClick={() => vrmInputRef.current?.click()}
                className="rounded border border-indigo-500/50 bg-indigo-600/25 px-2 py-1.5 text-indigo-200 transition hover:bg-indigo-600/40"
              >
                上传本地 .vrm
              </button>
            </div>

            {inspection && (
              <>
                <div className="mb-2.5 grid grid-cols-3 gap-1.5 rounded bg-[#0e121d] p-2 font-mono text-[11px]">
                  <div>
                    <div className="text-[10px] text-slate-500">总面数</div>
                    <div className="text-slate-100">
                      {inspection.totalTriangles.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Mesh / Skinned</div>
                    <div className="text-slate-100">
                      {inspection.structure.meshCount}/{inspection.structure.skinnedMeshCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">身高 / HeadY</div>
                    <div className="text-slate-100">
                      {inspection.measurement.heightMeters.toFixed(2)}/
                      {inspection.measurement.headY.toFixed(2)}m
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">MToon / PBR</div>
                    <div className="text-slate-100">
                      {inspection.structure.materials.mtoon} / {inspection.structure.materials.pbr}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">贴图 / 骨骼</div>
                    <div className="text-slate-100">
                      {inspection.structure.textureCount} / {inspection.structure.humanoid.boneCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">表情 / 弹簧骨</div>
                    <div className="text-slate-100">
                      {inspection.structure.expressions.count} /{' '}
                      {inspection.structure.springBone.jointCount}
                    </div>
                  </div>
                </div>

                {/* Material Inspector (deduplicated by material name) */}
                <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] text-slate-500">
                  <span>
                    材质 {materialInspectorRows.length}（合并描边变体 / 原始槽位{' '}
                    {inspection.materialRows.length}）
                  </span>
                  <span>s=Shift t=Toony g=GI</span>
                </div>
                <div className="lab-scroll max-h-52 overflow-y-auto rounded border border-slate-800/90 bg-[#0d111b]">
                  <table className="w-full table-fixed border-collapse text-left font-mono text-[10px]">
                    <thead className="sticky top-0 bg-[#141927] text-slate-400">
                      <tr>
                        <th className="w-[150px] px-2 py-1 font-medium">材质 / MToon 参数</th>
                        <th className="w-[48px] px-1.5 py-1 font-medium">类型</th>
                        <th className="w-[48px] px-1.5 py-1 font-medium">Alpha</th>
                        <th className="px-1.5 py-1 font-medium">特性</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {materialInspectorRows.map((row) => (
                        <tr
                          key={row.baseName}
                          className="align-top hover:bg-slate-800/35"
                          title={row.tooltip}
                        >
                          <td className="px-2 py-1">
                            <div className="truncate text-slate-200" title={row.baseName}>
                              {row.baseName}
                            </div>
                            <div
                              className="truncate text-[9px] text-slate-500"
                              title={`${row.textureSlots.join(', ') || '纯色无贴图'}`}
                            >
                              {row.textureSlots.length ? row.textureSlots.join(', ') : '纯色'}
                            </div>
                            <div className="truncate text-[9px] text-indigo-300/80">
                              {row.mtoonSummary} · 描边 {row.outlineSummary}
                            </div>
                          </td>
                          <td className="px-1.5 py-1">
                            <span
                              className={`rounded px-1 py-0.5 text-[9px] uppercase ${
                                row.kind === 'mtoon'
                                  ? 'bg-indigo-500/20 text-indigo-300'
                                  : row.kind === 'pbr'
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-700/60 text-slate-300'
                              }`}
                            >
                              {row.kind}
                            </span>
                          </td>
                          <td className="px-1.5 py-1 text-slate-400">{row.alphaMode}</td>
                          <td className="px-1.5 py-1 text-slate-400">
                            {row.featureBadges.join(' ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Section 1b: Texture Inspector */}
          {inspection && (
            <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="font-semibold text-slate-200">贴图检查 (Texture Inspector)</h2>
                <span className="font-mono text-[10px] text-slate-400">
                  {inspection.textureRows.length} 张 ·{' '}
                  {inspection.textureRows.filter((r) => r.source === 'embedded').length} 内嵌 /{' '}
                  {inspection.textureRows.filter((r) => r.source === 'sidecar').length} 旁挂
                </span>
              </div>
              <div className="lab-scroll max-h-44 space-y-1 overflow-y-auto rounded border border-slate-800/90 bg-[#0d111b] p-1.5">
                {inspection.textureRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-center gap-2 rounded border border-slate-800/70 bg-[#111624] px-1.5 py-1"
                    title={`${row.name}\n槽位: ${row.slots.join(', ')} (${row.materialCount} 材质)\n尺寸: ${row.width ?? '?'}×${row.height ?? '?'} · ${row.colorSpace} · flipY=${String(row.flipY)}\n来源: ${row.source}`}
                  >
                    {row.thumbnailDataUrl ? (
                      <img
                        src={row.thumbnailDataUrl}
                        alt=""
                        className="h-7 w-7 shrink-0 rounded border border-slate-700 object-cover"
                      />
                    ) : (
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-800 font-mono text-[9px] text-slate-500">
                        TEX
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[10px] text-slate-200" title={row.name}>
                        {row.name}
                      </div>
                      <div className="truncate font-mono text-[9px] text-slate-500">
                        {row.slots.join(', ')} · {row.width ?? '?'}×{row.height ?? '?'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] ${
                        row.colorSpace === 'sRGB'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-sky-500/15 text-sky-300'
                      }`}
                    >
                      {row.colorSpace}
                    </span>
                    <span className="shrink-0 rounded bg-slate-700/60 px-1 py-0.5 font-mono text-[9px] text-slate-300">
                      {row.source === 'sidecar' ? '旁挂' : '内嵌'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Section 2: 9 Camera Presets + FOV */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-200">测试机位与 FOV</h2>
              <span className="font-mono text-[10px] text-slate-400">
                {fovOverride ? `${fovOverride}° 固定` : '机位默认'}
              </span>
            </div>

            <div className="mb-2.5 grid grid-cols-3 gap-1.5">
              {CAMERA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`rounded border px-1.5 py-1.5 text-[11px] transition ${
                    activePreset === preset.id
                      ? 'border-indigo-400 bg-indigo-600/35 text-white'
                      : 'border-slate-700/80 bg-slate-800/60 text-slate-300 hover:bg-slate-700/80'
                  }`}
                >
                  {preset.shortLabel}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">FOV</span>
              <button
                type="button"
                onClick={() => setFovOverride(null)}
                className={`rounded border px-2 py-0.5 text-[11px] ${
                  fovOverride === null
                    ? 'border-indigo-400 bg-indigo-600/35 text-white'
                    : 'border-slate-700 bg-slate-800/60 text-slate-300'
                }`}
              >
                自动
              </button>
              {FOV_PRESETS.map((fov) => (
                <button
                  key={fov}
                  type="button"
                  onClick={() => setFovOverride(fov)}
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                    fovOverride === fov
                      ? 'border-indigo-400 bg-indigo-600/35 text-white'
                      : 'border-slate-700 bg-slate-800/60 text-slate-300'
                  }`}
                >
                  {fov}°
                </button>
              ))}
            </div>
          </section>

          {/* Section 3: Expressions Preview */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-200">表情预览 (ExpressionManager)</h2>
              <button
                type="button"
                onClick={handleResetExpressions}
                className="text-[11px] text-indigo-300 hover:text-indigo-200"
              >
                归零
              </button>
            </div>

            <div className="space-y-2">
              {EXPRESSION_PRESETS.map((expr) => {
                const value = expressionWeights[expr.key] ?? 0;
                const supported =
                  availableExpressionSet.size === 0 || availableExpressionSet.has(expr.key);
                return (
                  <label
                    key={expr.key}
                    className={`flex items-center gap-2 ${supported ? '' : 'opacity-45'}`}
                  >
                    <span className="w-16 shrink-0 text-[11px] text-slate-300">{expr.label}</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={value}
                      onChange={(e) => handleExpressionChange(expr.key, Number(e.target.value))}
                      className="lab-slider flex-1"
                    />
                    <span className="w-8 text-right font-mono text-[10px] text-slate-400">
                      {value.toFixed(2)}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Section 3b: Pose preset + head rotation */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-200">姿态与头部转角</h2>
              <button
                type="button"
                onClick={handleResetPose}
                className="text-[11px] text-indigo-300 hover:text-indigo-200"
              >
                归零姿态
              </button>
            </div>

            <div className="mb-2.5 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setPoseMode('t_pose')}
                className={`rounded border px-1.5 py-1.5 text-[11px] transition ${
                  poseMode === 't_pose'
                    ? 'border-indigo-400 bg-indigo-600/35 text-white'
                    : 'border-slate-700/80 bg-slate-800/60 text-slate-300 hover:bg-slate-700/80'
                }`}
              >
                T-Pose（原生）
              </button>
              <button
                type="button"
                onClick={() => setPoseMode('relaxed')}
                className={`rounded border px-1.5 py-1.5 text-[11px] transition ${
                  poseMode === 'relaxed'
                    ? 'border-indigo-400 bg-indigo-600/35 text-white'
                    : 'border-slate-700/80 bg-slate-800/60 text-slate-300 hover:bg-slate-700/80'
                }`}
              >
                放松站姿
              </button>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">头部左右</span>
                <input
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={headYawDeg}
                  onChange={(e) => setHeadYawDeg(Number(e.target.value))}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {headYawDeg > 0 ? `+${headYawDeg}` : headYawDeg}°
                </span>
              </label>
              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">头部俯仰</span>
                <input
                  type="range"
                  min={-20}
                  max={20}
                  step={1}
                  value={headPitchDeg}
                  onChange={(e) => setHeadPitchDeg(Number(e.target.value))}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {headPitchDeg > 0 ? `+${headPitchDeg}` : headPitchDeg}°
                </span>
              </label>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
              放松站姿复用 @neeko/vrm-adapter 共享旋转表（与 apps/client 同源）；默认 T-Pose
              保持 QA 基线一致。头部旋转用于检查刘海投影与面部阴影随转角变化。
            </p>
          </section>

          {/* Section 4: Lighting Controls */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-200">灯光控制</h2>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={turntableAutoSpin}
                  onChange={(e) => setTurntableAutoSpin(e.target.checked)}
                  className="accent-indigo-500"
                />
                自动转台光
              </label>
            </div>

            <div className="mb-3 grid grid-cols-4 gap-1">
              {LIGHTING_PRESET_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLightingPreset(opt.id)}
                  className={`rounded border px-1.5 py-1 text-[11px] transition ${
                    lightingPreset === opt.id
                      ? 'border-indigo-400 bg-indigo-600/35 text-white'
                      : 'border-slate-700/80 bg-slate-800/60 text-slate-300 hover:bg-slate-700/80'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">方位角</span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={profile.lighting.keyLight.azimuthDeg}
                  onChange={(e) => updateKeyLight({ azimuthDeg: Number(e.target.value) })}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {profile.lighting.keyLight.azimuthDeg}°
                </span>
              </label>

              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">仰角</span>
                <input
                  type="range"
                  min={5}
                  max={82}
                  step={1}
                  value={profile.lighting.keyLight.elevationDeg}
                  onChange={(e) => updateKeyLight({ elevationDeg: Number(e.target.value) })}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {profile.lighting.keyLight.elevationDeg}°
                </span>
              </label>

              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">主光强度</span>
                <input
                  type="range"
                  min={0}
                  max={3}
                  step={0.05}
                  value={profile.lighting.keyLight.intensity}
                  onChange={(e) => updateKeyLight({ intensity: Number(e.target.value) })}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {profile.lighting.keyLight.intensity.toFixed(2)}
                </span>
              </label>

              <div className="flex items-center justify-between pt-1">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={profile.lighting.ibl.enabled}
                    onChange={(e) => updateIbl({ enabled: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  启用 PMREM IBL
                </label>
                <span className="font-mono text-[10px] text-slate-400">
                  {profile.lighting.ibl.intensity.toFixed(2)}
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={1.5}
                step={0.02}
                disabled={!profile.lighting.ibl.enabled}
                value={profile.lighting.ibl.intensity}
                onChange={(e) => updateIbl({ intensity: Number(e.target.value) })}
                className="lab-slider disabled:opacity-40"
              />
            </div>

            <div className="mt-3 border-t border-slate-800 pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">我的灯光预设（本地）</span>
                <button
                  type="button"
                  onClick={handleSaveLightingPreset}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-200 transition hover:bg-slate-700"
                >
                  保存当前灯光
                </button>
              </div>
              {savedLighting.length === 0 ? (
                <p className="text-[10px] text-slate-500">暂无保存（保存后可一键恢复灯光与 faceReceiveShadow）</p>
              ) : (
                <div className="flex flex-wrap gap-1">
                  {savedLighting.map((preset) => (
                    <span
                      key={preset.id}
                      className="inline-flex items-center overflow-hidden rounded border border-slate-700 bg-slate-800/70"
                      title={`方位 ${preset.lighting.keyLight.azimuthDeg}° · 仰角 ${preset.lighting.keyLight.elevationDeg}° · 强度 ${preset.lighting.keyLight.intensity.toFixed(2)} · 预设 ${preset.lightingPreset}`}
                    >
                      <button
                        type="button"
                        onClick={() => handleApplyLightingPreset(preset)}
                        className="px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
                      >
                        {preset.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteLightingPreset(preset.id)}
                        className="px-1 py-0.5 text-[10px] text-slate-500 hover:bg-rose-900/50 hover:text-rose-200"
                        aria-label={`删除灯光 ${preset.name}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Section 5: Material / Shader / Post-Processing */}
          <section className="rounded-lg border border-slate-800 bg-[#151a28] p-3">
            <h2 className="mb-2 font-semibold text-slate-200">材质 / Shader / 后处理</h2>

            <div className="mb-2.5 flex items-center gap-1.5">
              <span className="w-14 shrink-0 text-[11px] text-slate-400">ToneMap</span>
              {TONE_MAPPING_OPTIONS.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => updateToneMapping(mode)}
                  className={`flex-1 rounded border py-1 text-[11px] ${
                    profile.renderer.toneMapping === mode
                      ? 'border-indigo-400 bg-indigo-600/35 text-white'
                      : 'border-slate-700 bg-slate-800/60 text-slate-300'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            <div className="mb-3 flex items-center gap-1.5">
              <span className="w-14 shrink-0 text-[11px] text-slate-400">ViewMode</span>
              {VIEW_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setViewMode(opt.id)}
                  className={`flex-1 rounded border py-1 text-[11px] ${
                    viewMode === opt.id
                      ? 'border-indigo-400 bg-indigo-600/35 text-white'
                      : 'border-slate-700 bg-slate-800/60 text-slate-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="mb-3 grid grid-cols-2 gap-y-2 text-[11px] text-slate-300">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={faceReceiveShadow}
                  onChange={(e) => setFaceReceiveShadow(e.target.checked)}
                  className="accent-indigo-500"
                />
                faceReceiveShadow
              </label>

              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={profile.materialRules.celExtension.faceSdf.enabled}
                  onChange={(e) => updateFaceSdf({ enabled: e.target.checked })}
                  className="accent-indigo-500"
                />
                faceSdf
              </label>

              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={profile.postProcessing.bloom.enabled}
                  onChange={(e) => toggleBloom(e.target.checked)}
                  className="accent-indigo-500"
                />
                Bloom (HDR)
              </label>

              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={profile.postProcessing.bloomGuard.enabled}
                  onChange={(e) => toggleBloomGuard(e.target.checked)}
                  className="accent-indigo-500"
                />
                BloomGuard
              </label>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">SDF 柔和度</span>
                <input
                  type="range"
                  min={0.005}
                  max={0.25}
                  step={0.005}
                  disabled={!profile.materialRules.celExtension.faceSdf.enabled}
                  value={profile.materialRules.celExtension.faceSdf.softness}
                  onChange={(e) => updateFaceSdf({ softness: Number(e.target.value) })}
                  className="lab-slider flex-1 disabled:opacity-40"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {profile.materialRules.celExtension.faceSdf.softness.toFixed(3)}
                </span>
              </label>

              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">SDF SSS</span>
                <input
                  type="range"
                  min={0}
                  max={0.6}
                  step={0.01}
                  disabled={!profile.materialRules.celExtension.faceSdf.enabled}
                  value={profile.materialRules.celExtension.faceSdf.sssIntensity}
                  onChange={(e) => updateFaceSdf({ sssIntensity: Number(e.target.value) })}
                  className="lab-slider flex-1 disabled:opacity-40"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {profile.materialRules.celExtension.faceSdf.sssIntensity.toFixed(2)}
                </span>
              </label>

              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">眼鼻保护</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={faceMaskStrength}
                  onChange={(e) => updateFaceSdf({ maskStrength: Number(e.target.value) })}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {faceMaskStrength.toFixed(2)}
                </span>
              </label>

              <label className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[11px] text-slate-300">刘海投影</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={faceBangShadowStrength}
                  onChange={(e) => updateFaceSdf({ bangShadowStrength: Number(e.target.value) })}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {faceBangShadowStrength.toFixed(2)}
                </span>
              </label>
            </div>

            <div className="mt-3 border-t border-slate-800 pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={eyeShader.enabled}
                    onChange={(e) => updateEyeShader({ enabled: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  眼球着色器 (G4 Eye Shader)
                </label>
                <button
                  type="button"
                  onClick={() => updateEyeShader({ ...DEFAULT_EYE_SHADER_CONFIG })}
                  className="text-[10px] text-indigo-300 hover:text-indigo-200"
                >
                  重置
                </button>
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-slate-300">虹膜视差</span>
                  <input
                    type="range"
                    min={0}
                    max={0.4}
                    step={0.01}
                    disabled={!eyeShader.enabled}
                    value={eyeShader.irisParallaxDepth}
                    onChange={(e) => updateEyeShader({ irisParallaxDepth: Number(e.target.value) })}
                    className="lab-slider flex-1 disabled:opacity-40"
                  />
                  <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                    {eyeShader.irisParallaxDepth.toFixed(2)}
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-slate-300">眼神高光</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    disabled={!eyeShader.enabled}
                    value={eyeShader.specularStrength}
                    onChange={(e) => updateEyeShader({ specularStrength: Number(e.target.value) })}
                    className="lab-slider flex-1 disabled:opacity-40"
                  />
                  <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                    {eyeShader.specularStrength.toFixed(2)}
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-slate-300">角膜菲涅尔</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    disabled={!eyeShader.enabled}
                    value={eyeShader.corneaFresnel}
                    onChange={(e) => updateEyeShader({ corneaFresnel: Number(e.target.value) })}
                    className="lab-slider flex-1 disabled:opacity-40"
                  />
                  <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                    {eyeShader.corneaFresnel.toFixed(2)}
                  </span>
                </label>
              </div>
            </div>

            <div className="mt-3 border-t border-slate-800 pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">MToon 校准 · mtoonTuning</span>
                <button
                  type="button"
                  onClick={() => updateMtoonTuning({ rimLightIntensity: 1, shadeSoftnessOffset: 0 })}
                  className="text-[10px] text-indigo-300 hover:text-indigo-200"
                >
                  重置 1.0 / 0
                </button>
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-slate-300">Rim 强度</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={mtoonTuning.rimLightIntensity}
                    onChange={(e) => updateMtoonTuning({ rimLightIntensity: Number(e.target.value) })}
                    className="lab-slider flex-1"
                  />
                  <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                    {mtoonTuning.rimLightIntensity.toFixed(2)}×
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="w-16 shrink-0 text-[11px] text-slate-300">明暗柔和度</span>
                  <input
                    type="range"
                    min={-0.3}
                    max={0.3}
                    step={0.01}
                    value={mtoonTuning.shadeSoftnessOffset}
                    onChange={(e) => updateMtoonTuning({ shadeSoftnessOffset: Number(e.target.value) })}
                    className="lab-slider flex-1"
                  />
                  <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                    {mtoonTuning.shadeSoftnessOffset > 0 ? '+' : ''}
                    {mtoonTuning.shadeSoftnessOffset.toFixed(2)}
                  </span>
                </label>
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                写入 RenderingProfile.materialRules.mtoonTuning（相对基础快照实时应用）：
                Rim 缩放各材质参数化边缘光；明暗柔和度负值收硬明暗交界、正值放软（Toony −0.85×、Shift +0.25×）。
              </p>
            </div>

            <div className="mt-3 border-t border-slate-800 pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">G3 实验开关 · celExtension.hairSpecScale</span>
                <button
                  type="button"
                  onClick={() => updateHairSpecScale(1)}
                  className="text-[10px] text-indigo-300 hover:text-indigo-200"
                >
                  重置 1.00×
                </button>
              </div>
              <label className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-[11px] text-slate-300">头发高光强度</span>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={hairSpecScale}
                  onChange={(e) => updateHairSpecScale(Number(e.target.value))}
                  className="lab-slider flex-1"
                />
                <span className="w-10 text-right font-mono text-[10px] text-slate-400">
                  {hairSpecScale.toFixed(2)}×
                </span>
              </label>
              <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                写入 RenderingProfile.celExtension.hairSpecScale（默认 1.00×；仅缩放 DesktopCel Hair Profile
                各向异性高光 0.44 → 当前 {(0.44 * hairSpecScale).toFixed(3)}），随 Profile 导出/导入与 A/B
                对比一起生效；0.00× 可消除头发灰白油光斑块。
              </p>
            </div>

            <div className="mt-3 border-t border-slate-800 pt-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">内置 Profile 预设</span>
                <span className="font-mono text-[10px] text-slate-500">{profile.name}</span>
              </div>
              <div className="mb-2 flex flex-wrap gap-1">
                {(
                  [
                    { label: '基线 (AgX)', preset: NEEKO_BASELINE_PROFILE },
                    { label: 'Anime v1 (ACES 冠军)', preset: NEEKO_ANIME_V1_CAL_ACES_PROFILE },
                    { label: 'Anime v1 (AgX 兼容)', preset: NEEKO_ANIME_V1_CAL_AGX_PROFILE },
                    { label: 'G4 终版 (ACES)', preset: NEEKO_G4_ANIME_PROFILE },
                    { label: 'G7 顶配 (ACES)', preset: NEEKO_G7_ANIME_PROFILE },
                  ] as const
                ).map((item) => {
                  const active = profile.name === item.preset.name;
                  return (
                    <button
                      key={item.preset.name}
                      type="button"
                      onClick={() => {
                        setProfile(item.preset);
                        setLightingPreset('default');
                        showNotice(`已切换 Profile：${item.label}`);
                      }}
                      className={`rounded border px-2 py-0.5 text-[10px] transition ${
                        active
                          ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                          : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Profile 管理（本地槽位 / diff）</span>
                <button
                  type="button"
                  onClick={handleSaveProfileSlot}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-200 transition hover:bg-slate-700"
                >
                  保存当前 Profile
                </button>
              </div>
              {savedProfiles.length > 0 && (
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {savedProfiles.map((slot) => (
                    <span
                      key={slot.id}
                      className="inline-flex items-center overflow-hidden rounded border border-slate-700 bg-slate-800/70"
                      title={`保存于 ${slot.savedAt || '—'}`}
                    >
                      <button
                        type="button"
                        onClick={() => handleApplyProfileSlot(slot)}
                        className="px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-700"
                      >
                        {slot.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteProfileSlot(slot.id)}
                        className="px-1 py-0.5 text-[10px] text-slate-500 hover:bg-rose-900/50 hover:text-rose-200"
                        aria-label={`删除 Profile ${slot.name}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <details className="mb-1 rounded border border-slate-800/80 bg-[#0d111b] px-2 py-1">
                <summary className="cursor-pointer font-mono text-[10px] text-slate-400">
                  与基线 NEEKO_BASELINE_PROFILE 差异 ({baselineDiff.length})
                </summary>
                {baselineDiff.length === 0 ? (
                  <p className="mt-1 text-[10px] text-slate-500">当前与基线完全一致</p>
                ) : (
                  <ul className="lab-scroll mt-1 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[9px] text-slate-400">
                    {baselineDiff.map((entry) => (
                      <li key={entry.path} className="truncate" title={`${entry.path}: ${entry.before} → ${entry.after}`}>
                        {entry.path}: {entry.before} → {entry.after}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
              {abBaseline && (
                <details open className="rounded border border-slate-800/80 bg-[#0d111b] px-2 py-1">
                  <summary className="cursor-pointer font-mono text-[10px] text-slate-400">
                    Before(A) ↔ After(B) 差异 ({abDiff.length})
                  </summary>
                  {abDiff.length === 0 ? (
                    <p className="mt-1 text-[10px] text-slate-500">A 与 B 当前参数一致</p>
                  ) : (
                    <ul className="lab-scroll mt-1 max-h-32 space-y-0.5 overflow-y-auto font-mono text-[9px] text-slate-400">
                      {abDiff.map((entry) => (
                        <li key={entry.path} className="truncate" title={`${entry.path}: A ${entry.before} → B ${entry.after}`}>
                          {entry.path}: A {entry.before} → B {entry.after}
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
