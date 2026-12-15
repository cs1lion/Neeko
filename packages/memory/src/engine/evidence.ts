import type { MentalSlotItem, MentalStateSlotRecord } from '@neeko/protocol';

/**
 * Shared mental-slot item views. All memory call sites must use these helpers
 * instead of ad-hoc `superseded !== true` filtering so prompt item indices and
 * provenance evidence stay consistent.
 */

export function isSlotItemExpired(item: MentalSlotItem, nowMs: number): boolean {
  if (!item.validUntil) return false;
  const untilMs = Date.parse(item.validUntil);
  return Number.isFinite(untilMs) && untilMs <= nowMs;
}

/** True when an item's effective start/update timestamp lies strictly after a causal `asOfMs` cutoff. */
export function isSlotItemFutureForAsOf(item: MentalSlotItem, asOfMs: number): boolean {
  const anchorIso = item.validFrom ?? item.updatedAt;
  if (!anchorIso) return false;
  const anchorMs = Date.parse(anchorIso);
  return Number.isFinite(anchorMs) && anchorMs > asOfMs;
}

/**
 * Items shown in the Mind slot menu and selectable by `c` indices:
 * excludes superseded and expired entries (and future items when `enforceCausalCutoff`
 * is active); resolved items remain visible so the model can avoid re-raising them.
 */
export function selectableSlotItems(
  slot: MentalStateSlotRecord,
  nowMs: number,
  options?: { readonly enforceCausalCutoff?: boolean },
): MentalSlotItem[] {
  const enforceCutoff = options?.enforceCausalCutoff === true;
  return slot.items.filter(
    (item) =>
      item.superseded !== true &&
      !isSlotItemExpired(item, nowMs) &&
      (!enforceCutoff || !isSlotItemFutureForAsOf(item, nowMs)),
  );
}

/** Active unresolved items used for evidence ranking and working-self cards. */
export function activeUnresolvedSlotItems(
  slot: MentalStateSlotRecord,
  nowMs: number,
  options?: { readonly enforceCausalCutoff?: boolean },
): MentalSlotItem[] {
  return selectableSlotItems(slot, nowMs, options).filter((item) => item.resolved !== true);
}

export function resolveSlotMenuSelection(
  slot: MentalStateSlotRecord,
  menuIndices: readonly number[] | undefined,
  nowMs: number,
  options?: { readonly enforceCausalCutoff?: boolean },
): MentalSlotItem[] {
  if (!menuIndices || menuIndices.length === 0) return [];
  const selectable = selectableSlotItems(slot, nowMs, options);
  const out: MentalSlotItem[] = [];
  for (const index of menuIndices) {
    const item = selectable[index];
    if (item) out.push(item);
  }
  return out;
}

function newestFirst(items: readonly MentalSlotItem[]): MentalSlotItem[] {
  return items
    .map((item, index) => ({
      item,
      index,
      ts: Number.isFinite(Date.parse(item.updatedAt)) ? Date.parse(item.updatedAt) : 0,
    }))
    .sort((a, b) => b.ts - a.ts || b.index - a.index)
    .map((entry) => entry.item);
}

/**
 * Resolves provenance-linked episode IDs for one slot with strict active-item
 * priority:
 *   1. explicitly selected active items,
 *   2. active unresolved items (newest first),
 *   3. other non-superseded items when no active item has evidence,
 *   4. slot-level provenance only when not exclusively tied to superseded items.
 *
 * This prevents a superseded preference's old episode (e.g. iced americano)
 * from being attached as evidence for its replacement (hot barley tea).
 */
export function resolveSlotEvidenceEpisodeIds(
  slot: MentalStateSlotRecord,
  options: {
    readonly selectedItems?: readonly MentalSlotItem[];
    readonly nowMs?: number;
    readonly enforceCausalCutoff?: boolean;
  } = {},
): string[] {
  const nowMs = options.nowMs ?? Date.now();
  const cutoffOpts = options.enforceCausalCutoff ? { enforceCausalCutoff: true } : undefined;
  const out: string[] = [];
  const add = (episodeId: string): void => {
    if (episodeId && !out.includes(episodeId)) out.push(episodeId);
  };

  const selectedItems = options.selectedItems ?? [];
  const hasExplicitSelection = selectedItems.length > 0;
  for (const item of selectedItems) {
    if (
      item.superseded === true ||
      isSlotItemExpired(item, nowMs) ||
      (options.enforceCausalCutoff && isSlotItemFutureForAsOf(item, nowMs))
    ) {
      continue;
    }
    for (const epId of item.episodeIds) add(epId);
  }

  if (out.length === 0) {
    const active = newestFirst(activeUnresolvedSlotItems(slot, nowMs, cutoffOpts));
    for (const item of active) {
      for (const epId of item.episodeIds) add(epId);
    }
  }

  if (out.length === 0) {
    const selectable = newestFirst(selectableSlotItems(slot, nowMs, cutoffOpts));
    for (const item of selectable) {
      for (const epId of item.episodeIds) add(epId);
    }
  }

  // Item-level evidence for an explicit item selection is authoritative; only
  // fall back to slot-level provenance when no item evidence was resolved.
  if (out.length === 0 || !hasExplicitSelection) {
    const staleEpisodeIds = new Set(
      slot.items
        .filter((item) => item.superseded === true || isSlotItemExpired(item, nowMs))
        .flatMap((item) => item.episodeIds),
    );
    const liveEpisodeIds = new Set(
      slot.items
        .filter((item) => item.superseded !== true && !isSlotItemExpired(item, nowMs))
        .flatMap((item) => item.episodeIds),
    );
    // Slot-level provenance preserves chronological append order for audit,
    // so read from tail to head to prioritize the newest supporting evidence.
    for (let i = slot.provenanceEpisodeIds.length - 1; i >= 0; i -= 1) {
      const epId = slot.provenanceEpisodeIds[i]!;
      if (staleEpisodeIds.has(epId) && !liveEpisodeIds.has(epId)) continue;
      add(epId);
    }
  }
  return out;
}
