import { useState, type CSSProperties } from 'react';
import type { VoiceVadProfile } from '@neeko/protocol';
import type { VoiceSessionUiState } from '../audio/voice-session-controller.js';
import { useEscapeToClose, useHoldGesture } from '../ui/continuity.js';
import {
  IconHeadphones,
  IconMic,
  IconMicOff,
  IconMoreHorizontal,
  IconPhoneOff,
  IconSpeaker,
  IconVideo,
  VoiceWaveGlyph,
} from '../ui/icons.js';

interface VoiceCallCapsuleProps {
  readonly voiceState: VoiceSessionUiState;
  readonly isOnline: boolean;
  readonly voiceEnabled?: boolean;
  readonly compact?: boolean;
  readonly onStartCall: () => void;
  readonly onOfflineHint?: () => void;
  readonly onHangup: () => void;
  readonly onToggleMute: () => void;
  readonly onVadProfileChange: (profile: VoiceVadProfile) => void;
  readonly onInterrupt: () => void;
  readonly onStartPtt: () => void;
  readonly onStopPtt: () => void;
  readonly onToggleCamera: () => void;
  readonly onSnapVision: () => void;
}

const STATUS_META: Record<
  VoiceSessionUiState['status'],
  { readonly text: string; readonly waveActive: boolean; readonly dotColor: string }
> = {
  idle: { text: '语音连麦', waveActive: false, dotColor: 'var(--neeko-accent)' },
  connecting: { text: '接通中', waveActive: true, dotColor: 'var(--neeko-warn)' },
  listening: { text: '聆听中', waveActive: true, dotColor: 'var(--neeko-live)' },
  thinking: { text: '思考中', waveActive: true, dotColor: 'var(--neeko-accent)' },
  speaking: { text: '说话中', waveActive: true, dotColor: 'var(--neeko-accent)' },
  error: { text: '重试连麦', waveActive: false, dotColor: 'var(--neeko-danger)' },
};

const PTT_HOLDING_STYLE: CSSProperties = {
  boxShadow: '0 0 0 2px var(--neeko-live-border), 0 6px 18px var(--neeko-live-soft)',
};

export function VoiceCallCapsule({
  voiceState,
  isOnline,
  voiceEnabled = true,
  compact = false,
  onStartCall,
  onOfflineHint,
  onHangup,
  onToggleMute,
  onVadProfileChange,
  onInterrupt,
  onStartPtt,
  onStopPtt,
  onToggleCamera,
  onSnapVision,
}: VoiceCallCapsuleProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const isActive = voiceState.status !== 'idle' && voiceState.status !== 'error';
  useEscapeToClose(moreOpen, () => setMoreOpen(false));
  const ptt = useHoldGesture(onStartPtt, onStopPtt, {
    enabled: voiceEnabled || isActive,
  });

  if (!voiceEnabled && !isActive) {
    return null;
  }

  const handleTriggerStart = () => {
    if (!isOnline) {
      onOfflineHint?.();
      return;
    }
    onStartCall();
  };

  if (!isActive) {
    if (voiceState.status === 'error') {
      const errorHint = voiceState.errorMessage ?? '连麦已中断，轻点重试';
      return (
        <button
          type="button"
          aria-disabled={!isOnline || undefined}
          onClick={handleTriggerStart}
          aria-label={
            voiceState.errorMessage
              ? `重试语音连麦：${voiceState.errorMessage}`
              : '重试实时语音连麦'
          }
          title={errorHint}
          className={`neeko-option neeko-tap pointer-events-auto inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--neeko-danger-border)] bg-[var(--neeko-danger-soft)] px-3.5 text-xs font-semibold text-[var(--neeko-danger)] ${
            compact ? 'h-11 flex-1' : 'py-2'
          } ${!isOnline ? 'opacity-60' : ''}`}
        >
          <IconMic size={15} />
          <span>重试连麦</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        aria-disabled={!isOnline || undefined}
        onClick={handleTriggerStart}
        aria-label="开启实时语音连麦"
        title={isOnline ? '开启实时语音连麦' : '离线预览模式（连上 Brain 后可语音连麦）'}
        className={`neeko-btn-accent neeko-option neeko-tap pointer-events-auto inline-flex items-center justify-center gap-2 rounded-full px-4 text-xs font-semibold tracking-tight ${
          compact ? 'h-11 flex-1 min-w-[7.5rem]' : 'py-2'
        } ${!isOnline ? 'opacity-65' : ''}`}
      >
        <IconMic size={15} />
        <span>语音连麦</span>
      </button>
    );
  }

  const badge = STATUS_META[voiceState.status];
  const statusText = voiceState.activeToolLabel ? '查询中' : badge.text;
  const vadIsSpeaker = voiceState.vadProfile === 'speaker';

  if (compact) {
    return (
      <div
        role="group"
        aria-label="语音连麦控制"
        className="pointer-events-auto relative flex flex-1 items-center justify-between gap-1"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {moreOpen && (
          <div className="absolute bottom-[calc(100%+12px)] left-1/2 z-30 -translate-x-1/2">
            <div className="neeko-glass-strong neeko-enter-pop flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1.5">
              <button
                type="button"
                onClick={() => onVadProfileChange(vadIsSpeaker ? 'headset' : 'speaker')}
                aria-pressed={vadIsSpeaker}
                className="neeko-chip neeko-tap inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium"
              >
                {vadIsSpeaker ? <IconSpeaker size={13} /> : <IconHeadphones size={13} />}
                <span>{vadIsSpeaker ? '外放' : '耳机'}</span>
              </button>
              <button
                type="button"
                {...ptt.bindings}
                aria-pressed={ptt.holding || voiceState.inputMode === 'ptt'}
                style={ptt.holding ? PTT_HOLDING_STYLE : undefined}
                className={`neeko-hold neeko-tap inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-medium ${
                  ptt.holding
                    ? 'bg-[var(--neeko-live)] text-white'
                    : 'neeko-chip'
                }`}
              >
                <span>{ptt.holding ? '松开发送' : '按住说'}</span>
              </button>
              <button
                type="button"
                onClick={onToggleCamera}
                aria-pressed={voiceState.cameraActive}
                className="neeko-chip neeko-tap inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium"
              >
                <IconVideo size={13} />
                <span>{voiceState.cameraActive ? '关镜头' : '镜头'}</span>
              </button>
              {voiceState.cameraActive && (
                <button
                  type="button"
                  onClick={onSnapVision}
                  className="neeko-btn-accent neeko-tap inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium"
                >
                  看一眼
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex min-w-0 items-center gap-1.5 pl-1.5">
          <VoiceWaveGlyph
            active={badge.waveActive && !voiceState.muted}
            className="shrink-0 text-[var(--neeko-live)]"
          />
          <span
            role="status"
            aria-live="polite"
            className="truncate text-xs font-semibold text-[var(--neeko-ink)]"
          >
            {statusText}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {voiceState.status === 'speaking' && (
            <button
              type="button"
              onClick={onInterrupt}
              className="neeko-chip neeko-tap inline-flex items-center justify-center rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--neeko-warn)]"
            >
              打断
            </button>
          )}
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={voiceState.muted}
            aria-label={voiceState.muted ? '取消静音' : '静音麦克风'}
            className={`neeko-tap inline-flex h-11 w-11 items-center justify-center rounded-full ${
              voiceState.muted
                ? 'bg-[var(--neeko-danger-soft)] text-[var(--neeko-danger)]'
                : 'neeko-btn-ghost'
            }`}
          >
            {voiceState.muted ? <IconMicOff size={16} /> : <IconMic size={16} />}
          </button>
          <button
            type="button"
            onClick={() => setMoreOpen((prev) => !prev)}
            aria-expanded={moreOpen}
            aria-label="更多语音选项"
            className="neeko-btn-ghost neeko-tap inline-flex h-11 w-11 items-center justify-center rounded-full"
          >
            <IconMoreHorizontal size={16} />
          </button>
          <button
            type="button"
            onClick={onHangup}
            aria-label="挂断语音"
            className="neeko-tap inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--neeko-danger)] text-white"
          >
            <IconPhoneOff size={15} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="语音连麦控制"
      className="neeko-enter-pop pointer-events-auto flex items-center gap-1 rounded-full bg-[var(--neeko-surface-subtle)] p-1 pl-3 text-xs font-medium"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span role="status" aria-live="polite" className="mr-1 flex items-center gap-2">
        <VoiceWaveGlyph
          active={badge.waveActive && !voiceState.muted}
          className="text-[var(--neeko-live)]"
        />
        <span key={statusText} className="neeko-text-enter whitespace-nowrap font-semibold text-[var(--neeko-ink)]">
          {statusText}
        </span>
      </span>

      <button
        type="button"
        onClick={onToggleMute}
        aria-pressed={voiceState.muted}
        aria-label={voiceState.muted ? '取消静音' : '静音麦克风'}
        title={voiceState.muted ? '取消静音' : '静音麦克风'}
        className={`neeko-option neeko-tap inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${
          voiceState.muted
            ? 'border border-[var(--neeko-danger-border)] bg-[var(--neeko-danger-soft)] text-[var(--neeko-danger)]'
            : 'neeko-btn-ghost'
        }`}
      >
        {voiceState.muted ? <IconMicOff size={14} /> : <IconMic size={14} />}
        <span>{voiceState.muted ? '已静音' : '静音'}</span>
      </button>

      <button
        type="button"
        onClick={() => onVadProfileChange(vadIsSpeaker ? 'headset' : 'speaker')}
        aria-pressed={vadIsSpeaker}
        aria-label={
          vadIsSpeaker
            ? '当前外放模式，点击切换为耳机灵敏模式'
            : '当前耳机模式，点击切换为外放防误触模式'
        }
        title={vadIsSpeaker ? '外放防误触模式' : '耳机灵敏模式'}
        className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium"
      >
        {vadIsSpeaker ? <IconSpeaker size={14} /> : <IconHeadphones size={14} />}
        <span>{vadIsSpeaker ? '外放' : '耳机'}</span>
      </button>

      {voiceState.status === 'speaking' && (
        <button
          type="button"
          onClick={onInterrupt}
          className="neeko-enter-pop neeko-option neeko-tap inline-flex items-center justify-center rounded-full border border-[var(--neeko-warn-border)] bg-[var(--neeko-warn-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--neeko-warn)]"
        >
          打断
        </button>
      )}

      <button
        type="button"
        {...ptt.bindings}
        aria-pressed={ptt.holding || voiceState.inputMode === 'ptt'}
        aria-label={ptt.holding ? '松开结束发言并发送' : '按住说话，松开发送'}
        title="按住说话，松开发送"
        style={ptt.holding ? PTT_HOLDING_STYLE : undefined}
        className={`neeko-hold neeko-option neeko-tap inline-flex items-center justify-center rounded-full px-3 py-1 text-[11px] font-medium ${
          ptt.holding || voiceState.inputMode === 'ptt'
            ? 'bg-[var(--neeko-live)] text-white'
            : 'neeko-btn-ghost'
        }`}
      >
        {ptt.holding ? '松开发送' : '按住说'}
      </button>

      <button
        type="button"
        onClick={onToggleCamera}
        aria-pressed={voiceState.cameraActive}
        aria-label={voiceState.cameraActive ? '关闭镜头' : '开启镜头让 Neeko 看见你'}
        title={voiceState.cameraActive ? '关闭镜头' : '开启镜头'}
        className="neeko-btn-ghost neeko-option neeko-tap inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium"
      >
        <IconVideo size={14} />
        <span>{voiceState.cameraActive ? '关镜头' : '镜头'}</span>
      </button>

      {voiceState.cameraActive && (
        <button
          type="button"
          onClick={onSnapVision}
          className="neeko-enter-pop neeko-chip neeko-option neeko-tap inline-flex items-center justify-center rounded-full px-2.5 py-1 text-[11px] font-medium"
        >
          看一眼
        </button>
      )}

      <button
        type="button"
        onClick={onHangup}
        aria-label="挂断语音"
        title="挂断语音"
        className="neeko-option neeko-tap inline-flex items-center justify-center gap-1 rounded-full bg-[var(--neeko-danger)] px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90"
      >
        <IconPhoneOff size={13} />
        <span>挂断</span>
      </button>

      {voiceState.visionPreviewUrl && (
        <img
          src={voiceState.visionPreviewUrl}
          alt="最近抓拍"
          className="ml-0.5 h-7 w-7 shrink-0 rounded-full border border-[var(--neeko-border-strong)] object-cover"
        />
      )}
    </div>
  );
}
