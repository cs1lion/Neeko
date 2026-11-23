import type { MomentPresetMeta } from '../engine/moment-presets.js';

export interface LiveCaptionMeta {
  readonly label: string;
  readonly text: string;
  readonly accentHex: string;
}

interface MomentCaptionPillProps {
  preset: MomentPresetMeta | null;
  liveCaption?: LiveCaptionMeta | null;
}

export function MomentCaptionPill({ preset, liveCaption = null }: MomentCaptionPillProps) {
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

  if (!display) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-9 z-20 flex justify-center px-4 neeko-safe-top">
      <div className="neeko-pill-glass mt-2 max-w-sm rounded-2xl border border-white/15 bg-slate-950/65 px-4 py-2.5 shadow-xl">
        <div className="mb-1 flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: display.accentHex }}
          />
          <span className="text-[11px] font-semibold tracking-wide text-slate-200">
            {display.label}
          </span>
        </div>
        <p className="text-[13px] leading-snug text-slate-100/95">{display.text}</p>
      </div>
    </div>
  );
}
