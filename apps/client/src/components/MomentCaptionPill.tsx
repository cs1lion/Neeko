import type { MomentPresetMeta } from '../engine/moment-presets.js';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';
import { VoiceWaveGlyph } from '../ui/icons.js';

export interface LiveCaptionMeta {
  readonly label: string;
  readonly text: string;
  readonly accentHex: string;
}

interface MomentCaptionPillProps {
  readonly preset: MomentPresetMeta | null;
  readonly liveCaption?: LiveCaptionMeta | null;
  readonly suppressed?: boolean;
  readonly bodyMode?: 'vrm3d' | 'live2d';
  readonly desktopRailOpen?: boolean;
  readonly speaking?: boolean;
}

export function MomentCaptionPill({
  preset,
  liveCaption = null,
  suppressed = false,
  bodyMode = 'vrm3d',
  desktopRailOpen = false,
  speaking = false,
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
  const isLive2D = bodyMode === 'live2d';

  // In Live2D anime mode, render as an editorial visual-novel dialogue card above the bottom dock.
  // In 3D Loft mode, render cleanly below the Top Safe Rail so the character torso stays unobstructed.
  if (isLive2D) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-hidden={exiting || undefined}
        className={`pointer-events-none fixed inset-x-0 z-20 flex justify-center px-4 transition-[padding-right,bottom] duration-200 ease-out ${
          desktopRailOpen ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]' : ''
        } ${exiting ? 'neeko-exit-pop neeko-presence-exit' : 'neeko-enter-pop'}`}
        style={{
          bottom:
            'calc(var(--neeko-hud-height, 5.25rem) + var(--neeko-approval-height, 0px) + var(--neeko-live2d-strip-offset, 0px) + 0.75rem)',
        }}
      >
        <div className="neeko-glass-strong relative w-full max-w-lg rounded-[20px] px-4 py-3.5 sm:px-5 sm:py-4">
          <div key={contentKey} className="neeko-enter-fade">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide"
                  style={{
                    backgroundColor: 'var(--neeko-accent-soft)',
                    color: 'var(--neeko-accent)',
                  }}
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: shown.accentHex }}
                    aria-hidden="true"
                  />
                  <span>{shown.label}</span>
                </span>
              </div>
              <VoiceWaveGlyph
                active={speaking}
                className="text-[var(--neeko-accent)]"
              />
            </div>
            <p className="text-[13.5px] leading-relaxed font-medium text-[var(--neeko-ink)] sm:text-sm">
              {shown.text}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-hidden={exiting || undefined}
      className={`pointer-events-none fixed inset-x-0 z-20 flex justify-center px-4 transition-[padding-right] duration-200 ease-out ${
        desktopRailOpen ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]' : ''
      } ${exiting ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'}`}
      style={{ top: 'calc(var(--neeko-edge-top) + 3rem)' }}
    >
      <div className="neeko-glass-strong max-w-md rounded-2xl px-4 py-2.5">
        <div key={contentKey} className="neeko-enter-fade">
          <div className="mb-1 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: shown.accentHex }}
                aria-hidden="true"
              />
              <span className="text-[11px] font-semibold tracking-wide text-[var(--neeko-ink-secondary)]">
                {shown.label}
              </span>
            </div>
            {speaking && <VoiceWaveGlyph active className="text-[var(--neeko-accent)]" />}
          </div>
          <p className="text-[13px] leading-snug text-[var(--neeko-ink)]">{shown.text}</p>
        </div>
      </div>
    </div>
  );
}
