import type { MomentPresetMeta } from '../engine/moment-presets.js';

interface MomentCaptionPillProps {
  preset: MomentPresetMeta | null;
}

export function MomentCaptionPill({ preset }: MomentCaptionPillProps) {
  if (!preset) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-20 flex justify-center px-4 neeko-safe-top">
      <div className="neeko-pill-glass mt-2 max-w-sm rounded-2xl border border-white/15 bg-slate-950/60 px-4 py-2.5 shadow-xl">
        <div className="mb-1 flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: preset.accentHex }}
          />
          <span className="text-[11px] font-semibold tracking-wide text-slate-200">
            {preset.label} · {preset.shortTag}
          </span>
        </div>
        <p className="text-[13px] leading-snug text-slate-100/95">{preset.caption}</p>
      </div>
    </div>
  );
}
