import type { VoiceVadProfile } from '@neeko/protocol';
import type { VoiceSessionUiState } from '../audio/voice-session-controller.js';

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
  error: { text: '连麦', dot: 'bg-rose-400' },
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

  if (!voiceEnabled && !isActive) {
    return null;
  }

  if (!isActive) {
    return (
      <button
        type="button"
        disabled={!isOnline}
        onClick={onStartCall}
        aria-label="开启实时语音连麦"
        className="neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-emerald-300/30 bg-slate-950/60 px-3 py-2 text-xs font-medium text-emerald-100 shadow-lg transition-transform active:scale-95 disabled:opacity-45"
      >
        <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
        <span>语音连麦</span>
      </button>
    );
  }

  const badge = STATUS_LABEL[voiceState.status];

  return (
    <div
      className="neeko-pill-glass pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-2xl border border-emerald-300/30 bg-slate-950/75 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 shadow-xl"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="flex items-center gap-1.5 pr-1">
        <span className={`inline-block h-2 w-2 rounded-full ${badge.dot}`} />
        <span>{voiceState.activeToolLabel ? '后台查询中' : badge.text}</span>
      </span>

      <button
        type="button"
        onClick={onToggleMute}
        className={`rounded-full px-2 py-1 ${
          voiceState.muted ? 'bg-rose-500/30 text-rose-100' : 'bg-white/10 text-slate-100'
        }`}
      >
        {voiceState.muted ? '已静音' : '静音'}
      </button>

      <button
        type="button"
        onClick={() =>
          onVadProfileChange(voiceState.vadProfile === 'headset' ? 'speaker' : 'headset')
        }
        title="切换耳机灵敏模式 / 外放防误触模式"
        className="rounded-full bg-white/10 px-2 py-1 text-slate-200"
      >
        {voiceState.vadProfile === 'headset' ? '耳机' : '外放'}
      </button>

      {voiceState.status === 'speaking' && (
        <button
          type="button"
          onClick={onInterrupt}
          className="rounded-full bg-amber-500/30 px-2 py-1 text-amber-100 active:scale-95"
        >
          打断
        </button>
      )}

      <button
        type="button"
        onPointerDown={onStartPtt}
        onPointerUp={onStopPtt}
        onPointerCancel={onStopPtt}
        onPointerLeave={onStopPtt}
        className={`rounded-full px-2 py-1 select-none ${
          voiceState.inputMode === 'ptt'
            ? 'bg-emerald-500 text-white'
            : 'bg-white/10 text-slate-100'
        }`}
      >
        按住说
      </button>

      <button
        type="button"
        onClick={onToggleCamera}
        className={`rounded-full px-2 py-1 ${
          voiceState.cameraActive ? 'bg-indigo-500/40 text-indigo-100' : 'bg-white/10 text-slate-200'
        }`}
      >
        {voiceState.cameraActive ? '关镜头' : '看镜头'}
      </button>

      {voiceState.cameraActive && (
        <button
          type="button"
          onClick={onSnapVision}
          className="rounded-full bg-indigo-500/30 px-2 py-1 text-indigo-100 active:scale-95"
        >
          看一眼
        </button>
      )}

      <button
        type="button"
        onClick={onHangup}
        className="rounded-full bg-rose-500/80 px-2.5 py-1 text-white active:scale-95"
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
