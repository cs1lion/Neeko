import crypto from 'node:crypto';
import {
  BrainCooldownError,
  type BrainWakeController,
} from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';

export interface SlashCommandContext {
  readonly brainTransport: BrainTransport;
  readonly wakeController?: BrainWakeController;
  readonly publicOrigin?: string;
}

export function buildCallDeepLink(
  publicOrigin: string | undefined,
  callId: string,
): string {
  const base = (publicOrigin ?? 'http://127.0.0.1:4100').replace(/\/+$/, '');
  return `${base}/?callId=${encodeURIComponent(callId)}`;
}

export function formatBrainCooldownMessage(err: BrainCooldownError): string {
  const retryText =
    typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
      ? `约 ${err.retryAfterSeconds} 秒后再唤醒`
      : '稍后再试试';
  return `Neeko 的云端小窝正在冷却休息中（InstaBox max-run 保护），${retryText}哦~`;
}

export function parseSlashCommand(text: string): '/status' | '/approvals' | '/dream' | '/call' | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const cmd = trimmed.split(/\s+/)[0]?.toLowerCase();
  if (cmd === '/status' || cmd === '/approvals' || cmd === '/dream' || cmd === '/call') {
    return cmd;
  }
  return null;
}

export async function handleSlashCommand(
  cmd: '/status' | '/approvals' | '/dream' | '/call',
  ctx: SlashCommandContext,
): Promise<string> {
  try {
    if (cmd === '/status') {
      const wakeStatus = await ctx.wakeController?.getStatus?.();
      const snap = await ctx.brainTransport.getSnapshot();
      const wakeLabel = wakeStatus?.state ?? 'unknown';
      const momentLabel = snap.emotionState.activeMoment?.type ?? 'calm';
      const lines = [
        `🏠 Neeko 状态摘要`,
        `• 小窝唤醒状态: ${wakeLabel}`,
        `• 当前心情: ${momentLabel} (V=${snap.emotionState.current.valence.toFixed(2)}, A=${snap.emotionState.current.arousal.toFixed(2)})`,
        `• 待审批数: ${snap.pendingApprovals.length}`,
        `• 来电邀请: ${snap.activeCallInvite ? snap.activeCallInvite.callId : '无'}`,
      ];
      if (
        typeof snap.memorySummary.dailyTokenUsage === 'number' &&
        typeof snap.memorySummary.dailyTokenBudget === 'number'
      ) {
        lines.push(
          `• 今日 Token 用量: ${snap.memorySummary.dailyTokenUsage} / ${snap.memorySummary.dailyTokenBudget}`,
        );
      }
      return lines.join('\n');
    }

    if (cmd === '/approvals') {
      const snap = await ctx.brainTransport.getSnapshot();
      if (snap.pendingApprovals.length === 0) {
        return '✅ 当前没有待审批的操作~';
      }
      const lines = snap.pendingApprovals.map(
        (a, idx) =>
          `${idx + 1}. [${a.riskLevel.toUpperCase()}] ${a.actionType} → ${a.target}\n   说明: ${a.summary}`,
      );
      return [`📋 待审批队列（${snap.pendingApprovals.length}）：`, ...lines].join('\n');
    }

    if (cmd === '/dream') {
      await ctx.brainTransport.debugDreaming();
      return '🌙 已触发 Neeko 夜间 Dreaming 整理，她会在整理好记忆后更新状态~';
    }

    // /call
    const snap = await ctx.brainTransport.getSnapshot();
    const callId = snap.activeCallInvite?.callId ?? `call_${crypto.randomUUID().slice(0, 8)}`;
    const link = buildCallDeepLink(ctx.publicOrigin, callId);
    return `📞 点击打开 3D 房间接听来电：\n${link}`;
  } catch (err) {
    if (err instanceof BrainCooldownError) {
      return formatBrainCooldownMessage(err);
    }
    throw err;
  }
}
