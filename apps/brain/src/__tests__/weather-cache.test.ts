import { TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
  type BrainDeltaEvent,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

describe('Step 5B / T3 — 45m cached RoomWeatherState & embodied activeTool ambient sync', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-weather-cache-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('caches env.get_weather_time for 45 minutes and broadcasts activeTool during tool execution', async () => {
    const clock = createFixedClock('2026-11-24T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    let weatherCalls = 0;
    const actions: ActionDescriptor[] = [
      {
        name: 'env.get_weather_time',
        description: 'Weather mock',
        inputSchema: { type: 'object', properties: {} },
        requiresApproval: false,
      },
    ];
    const mockRegistry: ActionPlugin = {
      pluginId: 'mock-weather',
      name: 'Mock Weather',
      description: 'Mock',
      actions,
      async execute(inv: ActionInvocation): Promise<ActionExecutionResult> {
        if (inv.actionName === 'env.get_weather_time') {
          weatherCalls += 1;
          return {
            success: true,
            data: {
              city: 'Shanghai',
              temperatureC: weatherCalls === 1 ? 15.2 : 18.4,
              weatherCode: weatherCalls === 1 ? 61 : 0,
              summary: 'Shanghai weather',
            },
          };
        }
        return { success: false, error: 'unknown' };
      },
    };

    let toolTurn = 0;
    const mockReasoning: ReasoningModelProvider = {
      providerId: 'mock-reasoning',
      async generateStructured<TOutput>(
        _req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        throw new Error('unused');
      },
      async generateWithTools(_req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        toolTurn += 1;
        if (toolTurn === 1) {
          return {
            text: null,
            toolCalls: [{ id: 'tc_w', name: 'env.get_weather_time', arguments: {} }],
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        }
        return {
          text: 'Weather checked.',
          toolCalls: [],
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      },
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      actionRegistry: mockRegistry,
      reasoningProvider: mockReasoning,
    });
    const seenDeltas: BrainDeltaEvent[] = [];
    brain.onDelta((events) => {
      seenDeltas.push(...events);
    });

    await brain.start();
    try {
      const snap1 = await brain.getSnapshot();
      expect(weatherCalls).toBe(1);
      expect(snap1.weatherState?.condition).toBe('rain');
      expect(snap1.weatherState?.temperatureC).toBe(15.2);

      // Within 45 minutes -> cache hit, no extra API call
      clock.advanceMs(20 * 60_000);
      const snap2 = await brain.getSnapshot();
      expect(weatherCalls).toBe(1);
      expect(snap2.weatherState?.condition).toBe('rain');

      // Past 45 minutes -> refreshes cleanly
      clock.advanceMs(30 * 60_000);
      const snap3 = await brain.getSnapshot();
      expect(weatherCalls).toBe(2);
      expect(snap3.weatherState?.condition).toBe('clear');

      // Executing tool via user_im emits activeTool ambient update
      await brain.enqueueEvent({
        id: 'evt_tool_vis',
        source: 'user_im',
        idempotencyKey: 'im:tool_vis',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: {
          channelId: 'feishu',
          externalUserId: 'ou_owner',
          externalMessageId: 'om_tv',
          text: '帮我查下天气',
        },
      });
      await brain.flush();

      const toolAmbients = seenDeltas.filter(
        (d) => d.kind === 'ambient.updated' && d.ambientState.activeTool != null,
      );
      expect(toolAmbients.length).toBeGreaterThanOrEqual(1);
    } finally {
      await brain.stop();
    }
  });
});
