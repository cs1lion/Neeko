export type NeekoShortcutAction =
  | 'toggle_zen'
  | 'exit_zen'
  | 'cycle_theme'
  | 'toggle_chat'
  | 'toggle_body_mode'
  | 'toggle_drawer'
  | 'toggle_mute'
  | 'toggle_shortcuts'
  | 'close_shortcuts';

export interface ShortcutItemMeta {
  readonly keycap: string;
  readonly label: string;
  readonly description: string;
  readonly category: 'view' | 'control';
}

export const NEEKO_SHORTCUT_ITEMS: readonly ShortcutItemMeta[] = [
  { keycap: 'Z', label: '纯净欣赏模式', description: '隐藏全部 HUD 界面并启用高清留影', category: 'view' },
  { keycap: 'T', label: '切换昼夜主题', description: '循环切换 自动 / 昼间奶油 / 夜间曜石', category: 'view' },
  { keycap: '2', label: '3D / 2D 热切换', description: '在 3D 房间与 2D Live2D 之间无缝切换', category: 'view' },
  { keycap: 'C', label: '展开 / 收起文字对话', description: '快速打开或关闭悬浮房间对话气泡', category: 'control' },
  { keycap: 'D', label: '打开 / 收起工作台', description: '展开右侧创作与调参控制面板', category: 'control' },
  { keycap: 'M', label: '全局静音切换', description: '一键静音或恢复语音播报与环境拟音', category: 'control' },
  { keycap: '?', label: '快捷键速查表', description: '随时呼出或收起本快捷键引导面板', category: 'view' },
  { keycap: 'Esc', label: '退出当前浮层', description: '关闭速查表、抽屉或退出纯净欣赏模式', category: 'view' },
];

export interface ShortcutEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly targetTagName?: string | null;
  readonly targetIsEditable?: boolean;
}

export interface ShortcutContext {
  readonly modalBlocked: boolean;
  readonly zenMode: boolean;
  readonly shortcutsOpen?: boolean;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Pure desktop keyboard shortcut resolver.
 * Never intercepts typing in inputs/textareas, IME composition, browser modifier combos,
 * or blocking modal states.
 */
export function resolveNeekoShortcut(
  ev: ShortcutEventLike,
  ctx: ShortcutContext,
): NeekoShortcutAction | null {
  if (ctx.modalBlocked) return null;
  if (ev.repeat || ev.isComposing) return null;
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return null;

  const upperTag = ev.targetTagName?.toUpperCase() ?? '';
  if (ev.targetIsEditable || EDITABLE_TAGS.has(upperTag)) {
    return null;
  }

  if (ev.key === 'Escape') {
    if (ctx.shortcutsOpen) return 'close_shortcuts';
    if (ctx.zenMode) return 'exit_zen';
    return null;
  }

  // '?' requires Shift+/ on standard keyboards, so check before the shiftKey guard.
  if (ev.key === '?' || (ev.key === '/' && ev.shiftKey)) {
    return 'toggle_shortcuts';
  }

  if (ev.shiftKey) return null;

  const lower = ev.key.toLowerCase();
  if (lower === 'z') return 'toggle_zen';
  if (lower === 't') return 'cycle_theme';
  if (lower === 'c') return 'toggle_chat';
  if (lower === '2') return 'toggle_body_mode';
  if (lower === 'd') return 'toggle_drawer';
  if (lower === 'm') return 'toggle_mute';
  return null;
}
