export const SELF_PROFILE_AXES = [
  'identity',
  'preference',
  'stance',
  'capability_boundary',
  'relationship',
] as const;

export type SelfProfileAxis = (typeof SELF_PROFILE_AXES)[number];

export type SelfProfileEntrySource = 'seed' | 'live_delta' | 'dreaming';

export interface SelfProfileEntry {
  readonly axis: SelfProfileAxis;
  readonly summary: string;
  readonly provenanceEpisodeIds: readonly string[];
  readonly confidence: number;
  readonly source: SelfProfileEntrySource;
  readonly observedAt: string;
  readonly superseded: boolean;
  readonly lowConfidence: boolean;
  readonly slotKey?: string;
  readonly supersededBy?: string;
  readonly updatedAt?: string;
}

export interface SelfProfile {
  readonly characterId: string;
  readonly generatedAt: string;
  readonly revision: number;
  readonly entries: readonly SelfProfileEntry[];
}

export interface MoodResidue {
  readonly dValence: number;
  readonly dArousal: number;
  readonly dAffection: number;
}

export interface IntrospectionMoment {
  readonly type: string;
  readonly reason: string;
}

export interface IntrospectionContext {
  readonly characterId: string;
  readonly generatedAt: string;
  readonly mood: {
    readonly valence: number;
    readonly arousal: number;
    readonly affection: number;
    readonly baseline?: {
      readonly valence: number;
      readonly arousal: number;
      readonly affection: number;
    };
    readonly residue?: MoodResidue;
    readonly activeMoment: IntrospectionMoment | null;
  };
  readonly openLoops: readonly { readonly slotKey: string; readonly text: string }[];
  readonly profileEntries: readonly SelfProfileEntry[];
  readonly relevantEpisodes: readonly {
    readonly episodeId: string;
    readonly slotKey: string;
    readonly excerpt: string;
  }[];
}

export type IdeaOrigin = 'curiosity' | 'reflection';
export type IdeaStatus = 'drafted' | 'acted' | 'skipped';

export interface IdeaNote {
  readonly id: string;
  readonly origin: IdeaOrigin;
  readonly text: string;
  readonly status: IdeaStatus;
  readonly moodHint?: string;
  readonly provenanceEpisodeIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ProactiveGateReason = 'quiet_hours' | 'cooldown' | 'daily_cap' | 'allowed';

export interface ProactiveGateResult {
  readonly allowed: boolean;
  readonly reason: ProactiveGateReason;
  readonly nextAllowedAtIso?: string;
}

export interface ProactiveGateStatus extends ProactiveGateResult {
  readonly usedToday: number;
  readonly dailyCap: number;
  readonly remainingToday: number;
  readonly cooldownMs: number;
  readonly quietHours: {
    readonly startHour: number;
    readonly endHour: number;
    readonly active: boolean;
    readonly timezone: string;
  };
  readonly lastProactiveAtIso: string | null;
}

export type ProfileHistorySource = 'mindmem_snapshot' | 'dreaming' | 'rollback';

export interface ProfileHistoryEntry {
  readonly revision: number;
  readonly capturedAt: string;
  readonly source: ProfileHistorySource;
  readonly entryCount: number;
}

export type SelfApprovalStatus =
  | 'pending'
  | 'executing'
  | 'executed'
  | 'rejected'
  | 'expired'
  | 'failed';

export interface SelfProactiveApproval {
  readonly id: string;
  readonly status: SelfApprovalStatus;
  readonly summary: string;
  readonly target: string;
  readonly requestedAt: string;
  readonly provenanceEpisodeIds: readonly string[];
}

export interface SelfAwarenessView {
  readonly generatedAt: string;
  readonly profile: SelfProfile;
  readonly entriesByAxis: Readonly<Record<SelfProfileAxis, readonly SelfProfileEntry[]>>;
  readonly introspection: IntrospectionContext;
  readonly residue: MoodResidue | null;
  readonly ideas: readonly IdeaNote[];
  readonly gate: ProactiveGateResult;
  readonly gateStatus: ProactiveGateStatus;
  readonly profileHistory: readonly ProfileHistoryEntry[];
  readonly proactiveApprovals: readonly SelfProactiveApproval[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function isAxis(value: unknown): value is SelfProfileAxis {
  return (
    value === 'identity' ||
    value === 'preference' ||
    value === 'stance' ||
    value === 'capability_boundary' ||
    value === 'relationship'
  );
}

function isEntrySource(value: unknown): value is SelfProfileEntrySource {
  return value === 'seed' || value === 'live_delta' || value === 'dreaming';
}

function isGateReason(value: unknown): value is ProactiveGateReason {
  return (
    value === 'quiet_hours' ||
    value === 'cooldown' ||
    value === 'daily_cap' ||
    value === 'allowed'
  );
}

function isHistorySource(value: unknown): value is ProfileHistorySource {
  return value === 'mindmem_snapshot' || value === 'dreaming' || value === 'rollback';
}

function isApprovalStatus(value: unknown): value is SelfApprovalStatus {
  return (
    value === 'pending' ||
    value === 'executing' ||
    value === 'executed' ||
    value === 'rejected' ||
    value === 'expired' ||
    value === 'failed'
  );
}

function parseProactiveApproval(raw: unknown): SelfProactiveApproval | null {
  const rec = asRecord(raw);
  if (
    !rec ||
    typeof rec.id !== 'string' ||
    typeof rec.summary !== 'string' ||
    !isApprovalStatus(rec.status) ||
    typeof rec.requestedAt !== 'string'
  ) {
    return null;
  }
  return {
    id: rec.id,
    status: rec.status,
    summary: rec.summary,
    target: typeof rec.target === 'string' ? rec.target : '',
    requestedAt: rec.requestedAt,
    provenanceEpisodeIds: asStringArray(rec.provenanceEpisodeIds),
  };
}

function roundDelta(delta: number): number {
  if (!Number.isFinite(delta)) return 0;
  const rounded = Math.round(delta * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseProfileEntry(raw: unknown): SelfProfileEntry | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (
    !isAxis(rec.axis) ||
    typeof rec.summary !== 'string' ||
    typeof rec.confidence !== 'number' ||
    !Number.isFinite(rec.confidence) ||
    !isEntrySource(rec.source) ||
    typeof rec.observedAt !== 'string' ||
    typeof rec.superseded !== 'boolean' ||
    typeof rec.lowConfidence !== 'boolean'
  ) {
    return null;
  }
  return {
    axis: rec.axis,
    summary: rec.summary,
    provenanceEpisodeIds: asStringArray(rec.provenanceEpisodeIds),
    confidence: Math.min(1, Math.max(0, rec.confidence)),
    source: rec.source,
    observedAt: rec.observedAt,
    superseded: rec.superseded,
    lowConfidence: rec.lowConfidence,
    ...(typeof rec.slotKey === 'string' ? { slotKey: rec.slotKey } : {}),
    ...(typeof rec.supersededBy === 'string' ? { supersededBy: rec.supersededBy } : {}),
    ...(typeof rec.updatedAt === 'string' ? { updatedAt: rec.updatedAt } : {}),
  };
}

function parseResidue(raw: unknown): MoodResidue | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (
    typeof rec.dValence !== 'number' ||
    !Number.isFinite(rec.dValence) ||
    typeof rec.dArousal !== 'number' ||
    !Number.isFinite(rec.dArousal) ||
    typeof rec.dAffection !== 'number' ||
    !Number.isFinite(rec.dAffection)
  ) {
    return null;
  }
  return {
    dValence: roundDelta(rec.dValence),
    dArousal: roundDelta(rec.dArousal),
    dAffection: roundDelta(rec.dAffection),
  };
}

export function groupProfileEntriesByAxis(
  entries: readonly SelfProfileEntry[],
): Readonly<Record<SelfProfileAxis, readonly SelfProfileEntry[]>> {
  const grouped: Record<SelfProfileAxis, SelfProfileEntry[]> = {
    identity: [],
    preference: [],
    stance: [],
    capability_boundary: [],
    relationship: [],
  };
  for (const entry of entries) {
    if (entry.superseded) continue;
    grouped[entry.axis].push(entry);
  }
  return grouped;
}

export function parseSelfAwarenessView(raw: unknown): SelfAwarenessView | null {
  const root = asRecord(raw);
  if (!root || typeof root.generatedAt !== 'string') return null;

  const profileRec = asRecord(root.profile);
  if (
    !profileRec ||
    typeof profileRec.characterId !== 'string' ||
    typeof profileRec.generatedAt !== 'string' ||
    typeof profileRec.revision !== 'number' ||
    !Number.isInteger(profileRec.revision) ||
    profileRec.revision < 1 ||
    !Array.isArray(profileRec.entries)
  ) {
    return null;
  }
  const profileEntries = profileRec.entries
    .map(parseProfileEntry)
    .filter((entry): entry is SelfProfileEntry => entry !== null);

  const introRec = asRecord(root.introspection);
  const moodRec = introRec ? asRecord(introRec.mood) : null;
  if (
    !introRec ||
    typeof introRec.characterId !== 'string' ||
    typeof introRec.generatedAt !== 'string' ||
    !moodRec ||
    typeof moodRec.valence !== 'number' ||
    typeof moodRec.arousal !== 'number' ||
    typeof moodRec.affection !== 'number'
  ) {
    return null;
  }

  const baselineRec = asRecord(moodRec.baseline);
  const baseline =
    baselineRec &&
    typeof baselineRec.valence === 'number' &&
    typeof baselineRec.arousal === 'number' &&
    typeof baselineRec.affection === 'number'
      ? {
          valence: baselineRec.valence,
          arousal: baselineRec.arousal,
          affection: baselineRec.affection,
        }
      : undefined;

  const moodResidue =
    parseResidue(moodRec.residue) ??
    (baseline
      ? {
          dValence: roundDelta(moodRec.valence - baseline.valence),
          dArousal: roundDelta(moodRec.arousal - baseline.arousal),
          dAffection: roundDelta(moodRec.affection - baseline.affection),
        }
      : undefined);

  const activeMomentRec = asRecord(moodRec.activeMoment);
  const activeMoment =
    activeMomentRec &&
    typeof activeMomentRec.type === 'string' &&
    typeof activeMomentRec.reason === 'string'
      ? { type: activeMomentRec.type, reason: activeMomentRec.reason }
      : null;

  const openLoops = Array.isArray(introRec.openLoops)
    ? introRec.openLoops
        .map((item) => {
          const rec = asRecord(item);
          if (!rec || typeof rec.slotKey !== 'string' || typeof rec.text !== 'string') return null;
          return { slotKey: rec.slotKey, text: rec.text };
        })
        .filter((item): item is { readonly slotKey: string; readonly text: string } => item !== null)
    : [];

  const relevantEpisodes = Array.isArray(introRec.relevantEpisodes)
    ? introRec.relevantEpisodes
        .map((item) => {
          const rec = asRecord(item);
          if (
            !rec ||
            typeof rec.episodeId !== 'string' ||
            typeof rec.slotKey !== 'string' ||
            typeof rec.excerpt !== 'string'
          ) {
            return null;
          }
          return { episodeId: rec.episodeId, slotKey: rec.slotKey, excerpt: rec.excerpt };
        })
        .filter(
          (
            item,
          ): item is { readonly episodeId: string; readonly slotKey: string; readonly excerpt: string } =>
            item !== null,
        )
    : [];

  const introProfileEntries = Array.isArray(introRec.profileEntries)
    ? introRec.profileEntries
        .map(parseProfileEntry)
        .filter((entry): entry is SelfProfileEntry => entry !== null)
    : profileEntries.filter((entry) => !entry.superseded);

  const ideas = Array.isArray(root.ideas)
    ? root.ideas
        .map((item): IdeaNote | null => {
          const rec = asRecord(item);
          if (
            !rec ||
            typeof rec.id !== 'string' ||
            typeof rec.text !== 'string' ||
            (rec.origin !== 'curiosity' && rec.origin !== 'reflection') ||
            (rec.status !== 'drafted' && rec.status !== 'acted' && rec.status !== 'skipped') ||
            typeof rec.createdAt !== 'string' ||
            typeof rec.updatedAt !== 'string'
          ) {
            return null;
          }
          return {
            id: rec.id,
            origin: rec.origin,
            text: rec.text,
            status: rec.status,
            ...(typeof rec.moodHint === 'string' ? { moodHint: rec.moodHint } : {}),
            provenanceEpisodeIds: asStringArray(rec.provenanceEpisodeIds),
            createdAt: rec.createdAt,
            updatedAt: rec.updatedAt,
          };
        })
        .filter((item): item is IdeaNote => item !== null)
    : [];

  const gateRec = asRecord(root.gate);
  if (!gateRec || typeof gateRec.allowed !== 'boolean' || !isGateReason(gateRec.reason)) {
    return null;
  }
  const gate: ProactiveGateResult = {
    allowed: gateRec.allowed,
    reason: gateRec.reason,
    ...(typeof gateRec.nextAllowedAtIso === 'string'
      ? { nextAllowedAtIso: gateRec.nextAllowedAtIso }
      : {}),
  };

  const gateStatusRec = asRecord(root.gateStatus);
  const quietRec = gateStatusRec ? asRecord(gateStatusRec.quietHours) : null;
  const gateStatus: ProactiveGateStatus =
    gateStatusRec &&
    typeof gateStatusRec.allowed === 'boolean' &&
    isGateReason(gateStatusRec.reason) &&
    typeof gateStatusRec.usedToday === 'number' &&
    typeof gateStatusRec.dailyCap === 'number' &&
    typeof gateStatusRec.remainingToday === 'number' &&
    typeof gateStatusRec.cooldownMs === 'number' &&
    quietRec &&
    typeof quietRec.startHour === 'number' &&
    typeof quietRec.endHour === 'number' &&
    typeof quietRec.active === 'boolean' &&
    typeof quietRec.timezone === 'string'
      ? {
          allowed: gateStatusRec.allowed,
          reason: gateStatusRec.reason,
          ...(typeof gateStatusRec.nextAllowedAtIso === 'string'
            ? { nextAllowedAtIso: gateStatusRec.nextAllowedAtIso }
            : {}),
          usedToday: Math.max(0, Math.floor(gateStatusRec.usedToday)),
          dailyCap: Math.max(0, Math.floor(gateStatusRec.dailyCap)),
          remainingToday: Math.max(0, Math.floor(gateStatusRec.remainingToday)),
          cooldownMs: Math.max(0, Math.floor(gateStatusRec.cooldownMs)),
          quietHours: {
            startHour: quietRec.startHour,
            endHour: quietRec.endHour,
            active: quietRec.active,
            timezone: quietRec.timezone,
          },
          lastProactiveAtIso:
            typeof gateStatusRec.lastProactiveAtIso === 'string'
              ? gateStatusRec.lastProactiveAtIso
              : null,
        }
      : {
          ...gate,
          usedToday: 0,
          dailyCap: 2,
          remainingToday: 2,
          cooldownMs: 90 * 60_000,
          quietHours: {
            startHour: 0,
            endHour: 7,
            active: gate.reason === 'quiet_hours',
            timezone: 'Asia/Shanghai',
          },
          lastProactiveAtIso: null,
        };

  const profileHistory: ProfileHistoryEntry[] = Array.isArray(root.profileHistory)
    ? root.profileHistory
        .map((item): ProfileHistoryEntry | null => {
          const rec = asRecord(item);
          if (
            !rec ||
            typeof rec.revision !== 'number' ||
            !Number.isInteger(rec.revision) ||
            rec.revision < 1 ||
            typeof rec.capturedAt !== 'string' ||
            !isHistorySource(rec.source) ||
            typeof rec.entryCount !== 'number'
          ) {
            return null;
          }
          return {
            revision: rec.revision,
            capturedAt: rec.capturedAt,
            source: rec.source,
            entryCount: Math.max(0, Math.floor(rec.entryCount)),
          };
        })
        .filter((item): item is ProfileHistoryEntry => item !== null)
    : [];

  const proactiveApprovals: SelfProactiveApproval[] = Array.isArray(root.proactiveApprovals)
    ? root.proactiveApprovals
        .map(parseProactiveApproval)
        .filter((item): item is SelfProactiveApproval => item !== null)
    : [];

  const rawByAxis = asRecord(root.entriesByAxis);
  const entriesByAxis: Readonly<Record<SelfProfileAxis, readonly SelfProfileEntry[]>> = rawByAxis
    ? {
        identity: Array.isArray(rawByAxis.identity)
          ? rawByAxis.identity
              .map(parseProfileEntry)
              .filter((e): e is SelfProfileEntry => e !== null)
          : [],
        preference: Array.isArray(rawByAxis.preference)
          ? rawByAxis.preference
              .map(parseProfileEntry)
              .filter((e): e is SelfProfileEntry => e !== null)
          : [],
        stance: Array.isArray(rawByAxis.stance)
          ? rawByAxis.stance
              .map(parseProfileEntry)
              .filter((e): e is SelfProfileEntry => e !== null)
          : [],
        capability_boundary: Array.isArray(rawByAxis.capability_boundary)
          ? rawByAxis.capability_boundary
              .map(parseProfileEntry)
              .filter((e): e is SelfProfileEntry => e !== null)
          : [],
        relationship: Array.isArray(rawByAxis.relationship)
          ? rawByAxis.relationship
              .map(parseProfileEntry)
              .filter((e): e is SelfProfileEntry => e !== null)
          : [],
      }
    : groupProfileEntriesByAxis(profileEntries);

  const residue = parseResidue(root.residue) ?? moodResidue ?? null;

  return {
    generatedAt: root.generatedAt,
    profile: {
      characterId: profileRec.characterId,
      generatedAt: profileRec.generatedAt,
      revision: profileRec.revision,
      entries: profileEntries,
    },
    entriesByAxis,
    introspection: {
      characterId: introRec.characterId,
      generatedAt: introRec.generatedAt,
      mood: {
        valence: moodRec.valence,
        arousal: moodRec.arousal,
        affection: moodRec.affection,
        ...(baseline ? { baseline } : {}),
        ...(moodResidue ? { residue: moodResidue } : {}),
        activeMoment,
      },
      openLoops,
      profileEntries: introProfileEntries,
      relevantEpisodes,
    },
    residue,
    ideas,
    gate,
    gateStatus,
    profileHistory,
    proactiveApprovals,
  };
}
