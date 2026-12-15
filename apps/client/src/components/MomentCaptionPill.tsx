import type { MomentPresetMeta } from '../engine/moment-presets.js';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';

export interface LiveCaptionMeta {
  readonly label: string;
  readonly text: string;
  readonly accentHex: string;
}

interface MomentCaptionPillProps {
  preset: MomentPresetMeta | null;
  liveCaption?: LiveCaptionMeta | null;
  suppressed?: boolean;
}

export function MomentCaptionPill({
  preset,
  liveCaption = null,
  suppressed = false,
}: MomentCaptionPillProps) {
  const display = liveCaption
    ? {
        label: liveCaption.label,
        text: liveCaption.text,
        accentHex: liveCaption.accentHex,
      }
    : preset
      ? {
          label: `${preset.label} · ${preset.shortTag}`,
          text: preset.caption,
          accentHex: preset.accentHex,
        }
      : null;

  const visible = Boolean(display) && !suppressed;
  const { mounted, exiting } = usePresence(visible, MOTION_DURATION.exit);
  const shown = useRetainedValue(display);

  if (!mounted || !shown) return null;

  const contentKey = `${shown.label}\u0000${shown.text}\u0000${shown.accentHex}`;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-hidden={exiting || undefined}
      className={`pointer-events-none fixed inset-x-0 top-9 z-20 flex justify-center px-4 neeko-safe-top ${
        exiting ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'
      }`}
    >
      <div className="neeko-pill-glass mt-2 max-w-sm rounded-2xl border border-white/15 bg-slate-950/65 px-4 py-2.5 shadow-xl">
        <div key={contentKey} className="neeko-enter-fade">
          <div className="mb-1 flex items-center gap-2">
            <span
              className="inline-block h-2 w-2 rounded-full transition-colors duration-200"
              style={{ backgroundColor: shown.accentHex }}
            />
            <span className="text-[11px] font-semibold tracking-wide text-slate-200">
              {shown.label}
            </span>
          </div>
          <p className="text-[13px] leading-snug text-slate-100/95">{shown.text}</p>
        </div>
      </div>
    </div>
  );
}
