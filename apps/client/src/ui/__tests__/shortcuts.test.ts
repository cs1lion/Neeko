import { describe, expect, it } from 'vitest';
import { resolveNeekoShortcut } from '../shortcuts.js';

const baseEvent = {
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  targetTagName: 'BODY',
  targetIsEditable: false,
};

describe('resolveNeekoShortcut', () => {
  it('maps single-key desktop ergonomic shortcuts cleanly', () => {
    const ctx = { modalBlocked: false, zenMode: false };
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'z' }, ctx)).toBe('toggle_zen');
    expect(resolveNeekoShortcut({ ...baseEvent, key: 't' }, ctx)).toBe('cycle_theme');
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'c' }, ctx)).toBe('toggle_chat');
    expect(resolveNeekoShortcut({ ...baseEvent, key: '2' }, ctx)).toBe('toggle_body_mode');
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'd' }, ctx)).toBe('toggle_drawer');
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'm' }, ctx)).toBe('toggle_mute');
    expect(resolveNeekoShortcut({ ...baseEvent, key: '?', shiftKey: true }, ctx)).toBe(
      'toggle_shortcuts',
    );
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'Escape' }, ctx)).toBeNull();
    expect(
      resolveNeekoShortcut({ ...baseEvent, key: 'Escape' }, { ...ctx, shortcutsOpen: true }),
    ).toBe('close_shortcuts');
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'Escape' }, { ...ctx, zenMode: true })).toBe(
      'exit_zen',
    );
  });

  it('never intercepts editable inputs, modifier combos, repeats, or blocking modals', () => {
    const ctx = { modalBlocked: false, zenMode: false };
    expect(
      resolveNeekoShortcut({ ...baseEvent, key: 'c', targetTagName: 'INPUT' }, ctx),
    ).toBeNull();
    expect(
      resolveNeekoShortcut({ ...baseEvent, key: '?', shiftKey: true, targetTagName: 'TEXTAREA' }, ctx),
    ).toBeNull();
    expect(
      resolveNeekoShortcut({ ...baseEvent, key: 't', targetIsEditable: true }, ctx),
    ).toBeNull();
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'c', ctrlKey: true }, ctx)).toBeNull();
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'z', metaKey: true }, ctx)).toBeNull();
    expect(resolveNeekoShortcut({ ...baseEvent, key: 'z', repeat: true }, ctx)).toBeNull();
    expect(
      resolveNeekoShortcut({ ...baseEvent, key: 'z' }, { modalBlocked: true, zenMode: false }),
    ).toBeNull();
  });
});
