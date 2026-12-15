import type { CSSProperties } from 'react';
import type { VoiceVadProfile } from '@neeko/protocol';
import type { VoiceSessionUiState } from '../audio/voice-session-controller.js';
import { useHoldGesture } from '../ui/continuity.js';

interface VoiceCallCapsuleProps {
  readonly voiceState: VoiceSessionUiState;
  readonly isOnline: boolean;
  readonly voiceEnabled?: boolean;
  readonly onStartCall: () => void;
  readonly onHangup: () => void;
  readonly onToggleMute: () => void;
  readonly onVadProfileChange: (profile: VoiceVadProfile) => void;
  readonly onInterrupt: () => void;
  readonly onStartPtt: () => void;
  readonly onStopPtt: () => void;
  readonly onToggleCamera: () => void;
  readonly onSnapVision: () => void;
}

const STATUS_LABEL: Record<VoiceSessionUiState['status'], { text: string; dot: string }> = {
  idle: { text: '连麦', dot: 'bg-emerald-400' },
  connecting: { text: '接通中', dot: 'bg-amber-400 animate-pulse' },
  listening: { text: '聆听中', dot: 'bg-emerald-400 animate-pulse' },
  thinking: { text: '思考中', dot: 'bg-sky-400 animate-pulse' },
  speaking: { text: '说话中', dot: 'bg-pink-400 animate-pulse' },
  error: { text: '重试连麦', dot: 'bg-rose-400' },
};

const PTT_HOLDING_STYLE: CSSProperties = {
  boxShadow:
    'inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 0 0 2px rgba(167, 243, 208, 0.78), 0 0 18px rgba(52, 211, 153, 0.55)',
};

export function VoiceCallCapsule({
  voiceState,
  isOnline,
  voiceEnabled = true,
  onStartCall,
  onHangup,
  onToggleMute,
  onVadProfileChange,
  onInterrupt,
  onStartPtt,
  onStopPtt,
  onToggleCamera,
  onSnapVision,
}: VoiceCallCapsuleProps) {
  const isActive = voiceState.status !== 'idle' && voiceState.status !== 'error';
  const ptt = useHoldGesture(onStartPtt, onStopPtt, {
    enabled: voiceEnabled || isActive,
  });

  if (!voiceEnabled && !isActive) {
    return null;
  }

  if (!isActive) {
    if (voiceState.status === 'error') {
      const errorHint = voiceState.errorMessage ?? '连麦已中断，轻点重试';
      return (
        <div className="neeko-enter-pop flex max-w-[min(17rem,calc(100vw_-_1.5rem))] flex-col items-end gap-1">
          <button
            type="button"
            disabled={!isOnline}
            onClick={onStartCall}
            aria-label={
              voiceState.errorMessage
                ? `重试语音连麦：${voiceState.errorMessage}`
                : '重试实时语音连麦'
            }
            title={errorHint}
            className="neeko-pill-glass neeko-tap pointer-events-auto inline-flex items-center justify-center gap-1.5 rounded-full border border-rose-300/45 bg-slate-950/75 px-3 py-2 text-xs font-semibold text-rose-100 shadow-lg transition-colors enabled:hover:border-rose-300/70 enabled:hover:bg-rose-950/55 disabled:opacity-45"
          >
            <span
              className="inline-block h-2 w-2 rounded-full bg-rose-400 transition-colors"
              aria-hidden="true"
            />
            <span>重试连麦</span>
          </button>
          <span
            role="status"
            className="inline-block max-w-full truncate rounded-full border border-rose-300/20 bg-slate-950/70 px-2.5 py-0.5 text-[10px] leading-snug text-rose-100/85 shadow-md"
          >
            {errorHint}
          </span>
        </div>
      );
    }

    return (
      <button
        type="button"
        disabled={!isOnline}
        onClick={onStartCall}
        aria-label="开启实时语音连麦"
        className="neeko-pill-glass neeko-enter-pop neeko-tap pointer-events-auto inline-flex items-center justify-center gap-1.5 rounded-full border border-emerald-300/30 bg-slate-950/60 px-3 py-2 text-xs font-medium text-emerald-100 shadow-lg transition-colors enabled:hover:border-emerald-300/55 enabled:hover:bg-slate-900/70 disabled:opacity-45"
      >
        <span
          className="inline-block h-2 w-2 rounded-full bg-emerald-400 transition-colors"
          aria-hidden="true"
        />
        <span>语音连麦</span>
      </button>
    );
  }

  const badge = STATUS_LABEL[voiceState.status];
  const statusText = voiceState.activeToolLabel ? '后台查询中' : badge.text;
  const vadIsSpeaker = voiceState.vadProfile === 'speaker';

  return (
    <div
      role="group"
      aria-label="语音连麦控制"
      className="neeko-pill-glass neeko-enter-pop pointer-events-auto flex flex-wrap items-center gap-1 rounded-2xl border border-emerald-300/30 bg-slate-950/75 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 shadow-xl transition-[border-color,background-color,box-shadow] duration-200"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span role="status" aria-live="polite" className="flex items-center gap-1.5 pr-1">
        <span
          className={`inline-block h-2 w-2 shrink-0 rounded-full transition-colors duration-200 ${badge.dot}`}
          aria-hidden="true"
        />
        <span key={statusText} className="neeko-text-enter whitespace-nowrap">
          {statusText}
        </span>
      </span>

      <button
        type="button"
        onClick={onToggleMute}
        aria-pressed={voiceState.muted}
        aria-label={voiceState.muted ? '取消静音' : '静音麦克风'}
        title={voiceState.muted ? '取消静音' : '静音麦克风'}
        className={`neeko-option neeko-tap inline-flex min-w-[3.25rem] items-center justify-center rounded-full border px-2 py-1 ${
          voiceState.muted
            ? 'border-rose-300/45 bg-rose-500/30 text-rose-100 hover:bg-rose-500/40'
            : 'border-white/10 bg-white/10 text-slate-100 hover:bg-white/15'
        }`}
      >
        {voiceState.muted ? '已静音' : '静音'}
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
        title={
          vadIsSpeaker
            ? '外放防误触模式 · 轻点切换为耳机灵敏模式'
            : '耳机灵敏模式 · 轻点切换为外放防误触模式'
        }
        className={`neeko-option neeko-tap inline-flex min-w-[3.25rem] items-center justify-center rounded-full border px-2 py-1 ${
          vadIsSpeaker
            ? 'border-amber-300/45 bg-amber-500/25 text-amber-100 hover:bg-amber-500/35'
            : 'border-emerald-300/40 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
        }`}
      >
        {vadIsSpeaker ? '外放' : '耳机'}
      </button>

      {voiceState.status === 'speaking' && (
        <button
          type="button"
          onClick={onInterrupt}
          className="neeko-enter-pop neeko-option neeko-tap inline-flex min-w-[2.75rem] items-center justify-center rounded-full border border-amber-300/35 bg-amber-500/30 px-2.5 py-1 text-amber-100 hover:bg-amber-500/40"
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
        className={`neeko-hold neeko-option neeko-tap inline-flex min-w-[4rem] items-center justify-center rounded-full border px-2 py-1 ${
          ptt.holding
            ? 'border-emerald-200/80 bg-emerald-500 text-white'
            : voiceState.inputMode === 'ptt'
              ? 'border-emerald-300/45 bg-emerald-500/85 text-white'
              : 'border-white/10 bg-white/10 text-slate-100 hover:bg-white/15'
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
        className={`neeko-option neeko-tap inline-flex min-w-[3.5rem] items-center justify-center rounded-full border px-2 py-1 ${
          voiceState.cameraActive
            ? 'border-indigo-300/45 bg-indigo-500/40 text-indigo-100 hover:bg-indigo-500/50'
            : 'border-white/10 bg-white/10 text-slate-200 hover:bg-white/15'
        }`}
      >
        {voiceState.cameraActive ? '关镜头' : '看镜头'}
      </button>

      {voiceState.cameraActive && (
        <button
          type="button"
          onClick={onSnapVision}
          className="neeko-enter-pop neeko-option neeko-tap inline-flex min-w-[3.25rem] items-center justify-center rounded-full border border-indigo-300/30 bg-indigo-500/30 px-2 py-1 text-indigo-100 hover:bg-indigo-500/40"
        >
          看一眼
        </button>
      )}

      <button
        type="button"
        onClick={onHangup}
        className="neeko-option neeko-tap inline-flex min-w-[2.75rem] items-center justify-center rounded-full border border-rose-300/30 bg-rose-500/80 px-2.5 py-1 text-white hover:border-rose-200/50 hover:bg-rose-500"
      >
        挂断
      </button>

      {(voiceState.cameraActive || voiceState.visionHint || voiceState.visionPreviewUrl) && (
        <span className="flex w-full items-center gap-1.5 pt-0.5 text-[10px] leading-tight text-slate-300">
          {voiceState.visionPreviewUrl && (
            <img
              src={voiceState.visionPreviewUrl}
              alt="最近抓拍"
              className="h-8 w-8 shrink-0 rounded-md border border-indigo-300/40 object-cover"
            />
          )}
          <span className="truncate">{voiceState.visionHint ?? '镜头已开启'}</span>
        </span>
      )}
    </div>
  );
}
