import type { CameraDirectorMode, VoiceVadProfile } from '@neeko/protocol';
import type { RefObject } from 'react';
import type { VoiceSessionUiState } from '../audio/voice-session-controller.js';
import type { OrbitFocusPreset } from '../engine/orbit-camera.js';
import type { ClientBodyMode } from '../storage/preferences.js';
import {
  IconCamera,
  IconCube3D,
  IconOrbit,
  IconPortrait2D,
  IconSliders,
} from '../ui/icons.js';
import { OrbitControlsBar } from './OrbitControlsBar.js';
import { RoomChatTrigger } from './RoomChatCapsule.js';
import { VoiceCallCapsule } from './VoiceCallCapsule.js';

export interface SpatialCommandDockProps {
  readonly dockRef: RefObject<HTMLDivElement | null>;
  readonly creatorTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly hidden: boolean;
  readonly desktopRailOpen: boolean;
  readonly isOnline: boolean;
  readonly voiceEnabled: boolean;
  readonly voiceState: VoiceSessionUiState;
  readonly chatOpen: boolean;
  readonly chatUnreadCount: number;
  readonly bodyMode: ClientBodyMode;
  readonly cameraMode: CameraDirectorMode;
  readonly cameraModeLabel: string;
  readonly activeOrbitPreset: OrbitFocusPreset | null;
  readonly drawerOpen: boolean;
  readonly onStartCall: () => void;
  readonly onOfflineVoiceHint?: () => void;
  readonly onHangup: () => void;
  readonly onToggleMute: () => void;
  readonly onVadProfileChange: (profile: VoiceVadProfile) => void;
  readonly onInterrupt: () => void;
  readonly onStartPtt: () => void;
  readonly onStopPtt: () => void;
  readonly onToggleCamera: () => void;
  readonly onSnapVision: () => void;
  readonly onToggleChat: () => void;
  readonly onToggleBodyMode: () => void;
  readonly onPreloadLive2D: () => void;
  readonly onCycleCameraMode: () => void;
  readonly onToggleFreeOrbit: () => void;
  readonly onSelectOrbitPreset: (preset: OrbitFocusPreset) => void;
  readonly onToggleDrawer: () => void;
  readonly onPreloadDrawer: () => void;
}

/**
 * Separated Desktop & Mobile Spatial Command Architecture:
 * - Desktop (>= lg): Optically centered unified spatial glass capsule dock; stays accessible
 *   and smoothly shifts left when the right floating inspector rail opens.
 * - Mobile (< lg): Ergonomic thumb-zone single-row dock (<= 14% viewport height) with 44px+ targets.
 */
export function SpatialCommandDock({
  dockRef,
  creatorTriggerRef,
  hidden,
  desktopRailOpen,
  isOnline,
  voiceEnabled,
  voiceState,
  chatOpen,
  chatUnreadCount,
  bodyMode,
  cameraMode,
  cameraModeLabel,
  activeOrbitPreset,
  drawerOpen,
  onStartCall,
  onOfflineVoiceHint,
  onHangup,
  onToggleMute,
  onVadProfileChange,
  onInterrupt,
  onStartPtt,
  onStopPtt,
  onToggleCamera,
  onSnapVision,
  onToggleChat,
  onToggleBodyMode,
  onPreloadLive2D,
  onCycleCameraMode,
  onToggleFreeOrbit,
  onSelectOrbitPreset,
  onToggleDrawer,
  onPreloadDrawer,
}: SpatialCommandDockProps) {
  const voiceActive = voiceState.status !== 'idle' && voiceState.status !== 'error';

  return (
    <div
      ref={dockRef}
      data-hidden={hidden ? 'true' : 'false'}
      aria-hidden={hidden || undefined}
      inert={hidden ? true : undefined}
      className={`neeko-dock pointer-events-none fixed inset-x-[var(--neeko-edge-x)] bottom-0 z-20 flex flex-col items-center gap-2 neeko-safe-bottom transition-[padding-right,opacity,transform] duration-200 ease-out ${
        desktopRailOpen
          ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]'
          : ''
      }`}
    >
      <OrbitControlsBar
        visible={bodyMode === 'vrm3d' && cameraMode === 'free_orbit'}
        activePreset={activeOrbitPreset}
        onSelectPreset={onSelectOrbitPreset}
        onExit={onToggleFreeOrbit}
      />

      {/* DESKTOP (>= lg): Centered Floating Spatial Command Dock */}
      <nav
        aria-label="主空间控制台"
        className="neeko-glass pointer-events-auto hidden max-w-full items-center gap-1 rounded-full p-1.5 lg:flex"
      >
        <VoiceCallCapsule
          voiceState={voiceState}
          isOnline={isOnline}
          voiceEnabled={voiceEnabled}
          onStartCall={onStartCall}
          onOfflineHint={onOfflineVoiceHint}
          onHangup={onHangup}
          onToggleMute={onToggleMute}
          onVadProfileChange={onVadProfileChange}
          onInterrupt={onInterrupt}
          onStartPtt={onStartPtt}
          onStopPtt={onStopPtt}
          onToggleCamera={onToggleCamera}
          onSnapVision={onSnapVision}
        />

        {(voiceEnabled || voiceActive) && (
          <span className="neeko-divider-v mx-0.5 h-5" aria-hidden="true" />
        )}

        <RoomChatTrigger
          open={chatOpen}
          isOnline={isOnline}
          unreadCount={chatUnreadCount}
          onToggle={onToggleChat}
        />

        <button
          type="button"
          onClick={onToggleBodyMode}
          onPointerEnter={onPreloadLive2D}
          onFocus={onPreloadLive2D}
          aria-pressed={bodyMode === 'live2d'}
          aria-label={bodyMode === 'live2d' ? '切回3D房间身体' : '切换为2D Live2D身体'}
          title={
            bodyMode === 'live2d'
              ? '当前 2D 立绘，点击切回 3D 房间 (2)'
              : '切换至 2D Live2D 二次元界面 (2)'
          }
          className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium"
        >
          <span key={`icon-${bodyMode}`} className="neeko-icon-pop inline-flex">
            {bodyMode === 'live2d' ? <IconPortrait2D size={15} /> : <IconCube3D size={15} />}
          </span>
          <span key={`label-${bodyMode}`} className="neeko-text-enter min-w-[3rem] text-center">
            {bodyMode === 'live2d' ? '2D 立绘' : '3D 房间'}
          </span>
        </button>

        {bodyMode === 'vrm3d' && (
          <>
            <button
              type="button"
              onClick={onCycleCameraMode}
              aria-label="切换机位"
              title="切换 3D 镜头机位"
              className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium"
            >
              <span key={`cam-icon-${cameraMode}`} className="neeko-icon-pop inline-flex">
                <IconCamera size={15} />
              </span>
              <span key={`cam-label-${cameraModeLabel}`} className="neeko-text-enter min-w-[2.25rem] text-center">
                {cameraModeLabel}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleFreeOrbit}
              aria-pressed={cameraMode === 'free_orbit'}
              aria-label={cameraMode === 'free_orbit' ? '退出自由视角' : '进入自由视角'}
              title={cameraMode === 'free_orbit' ? '退出 360° 自由环绕' : '360° 自由视角'}
              className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium"
            >
              <IconOrbit size={15} />
              <span>环绕</span>
            </button>
          </>
        )}

        <span className="neeko-divider-v mx-0.5 h-5" aria-hidden="true" />

        <button
          ref={creatorTriggerRef}
          type="button"
          onClick={onToggleDrawer}
          onPointerEnter={onPreloadDrawer}
          onFocus={onPreloadDrawer}
          aria-haspopup="dialog"
          aria-expanded={drawerOpen}
          aria-pressed={drawerOpen}
          aria-label="造物主调试"
          title="打开舞台与造物主工作台 (D)"
          className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium"
        >
          <IconSliders size={15} />
          <span>造物主调试</span>
        </button>
      </nav>

      {/* MOBILE (< lg): Ergonomic Thumb-Zone Single-Row Dock */}
      <nav
        aria-label="移动端主控制台"
        className="neeko-glass pointer-events-auto flex w-full max-w-[420px] items-center justify-between gap-1.5 rounded-full p-1.5 lg:hidden"
      >
        <RoomChatTrigger
          open={chatOpen}
          isOnline={isOnline}
          unreadCount={chatUnreadCount}
          iconOnly
          onToggle={onToggleChat}
        />

        <VoiceCallCapsule
          voiceState={voiceState}
          isOnline={isOnline}
          voiceEnabled={voiceEnabled}
          compact
          onStartCall={onStartCall}
          onOfflineHint={onOfflineVoiceHint}
          onHangup={onHangup}
          onToggleMute={onToggleMute}
          onVadProfileChange={onVadProfileChange}
          onInterrupt={onInterrupt}
          onStartPtt={onStartPtt}
          onStopPtt={onStopPtt}
          onToggleCamera={onToggleCamera}
          onSnapVision={onSnapVision}
        />

        {!voiceActive && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleBodyMode}
              onTouchStart={onPreloadLive2D}
              aria-pressed={bodyMode === 'live2d'}
              aria-label={bodyMode === 'live2d' ? '切回3D房间身体' : '切换为2D Live2D身体'}
              className="neeko-btn-ghost neeko-option inline-flex h-11 w-11 items-center justify-center rounded-full text-xs font-semibold"
            >
              <span key={bodyMode} className="neeko-icon-pop inline-flex">
                {bodyMode === 'live2d' ? <IconPortrait2D size={17} /> : <IconCube3D size={17} />}
              </span>
            </button>

            {bodyMode === 'vrm3d' && (
              <button
                type="button"
                onClick={onCycleCameraMode}
                aria-label="切换机位"
                className="neeko-btn-ghost neeko-option inline-flex h-11 w-11 items-center justify-center rounded-full"
              >
                <span key={cameraMode} className="neeko-icon-pop inline-flex">
                  <IconCamera size={17} />
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleDrawer}
              onTouchStart={onPreloadDrawer}
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              aria-pressed={drawerOpen}
              aria-label="造物主调试"
              className="neeko-btn-ghost neeko-option inline-flex h-11 w-11 items-center justify-center rounded-full"
            >
              <IconSliders size={17} />
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}
