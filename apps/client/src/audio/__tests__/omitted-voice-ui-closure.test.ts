import { describe, expect, it, vi } from 'vitest';
import {
  ClientSessionOrchestrator,
  type SessionScenePort,
} from '../../session/client-session-orchestrator.js';
import { VoiceSessionController } from '../voice-session-controller.js';

function createStubScenePort(): SessionScenePort {
  return {
    getBodyState: () => ({ outfit: 'work', posture: 'stand', lastInteractionSec: 0 }),
    applyVoiceDirective: () => ({ accepted: true, clientGuardFlags: [] }),
    applySegmentAnticipation: () => null,
    onSegmentStart: () => null,
    onSegmentTimingUpdate: () => {},
    onSegmentEnd: () => null,
    setWaitingForTts: () => {},
    applySomaticPriming: () => {},
    attachTurnBus: () => () => {},
    attachVoiceController: () => {},
    markActivity: () => {},
    triggerMomentLipSyncBurst: () => {},
    clearMomentLipSyncBurst: () => {},
    applySomaticBias: () => {},
  };
}

describe('Omitted Voice UI & Orchestrator Lifecycle Regressions (N-15, N-20)', () => {
  it('N-15: stopCall sets status="error" with errorMessage when asError=true and "idle" on normal hangup', () => {
    const states: Array<{ status: string; errorMessage: string | null }> = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onStateChange: (s) => states.push({ status: s.status, errorMessage: s.errorMessage }),
    });

    // Error-driven termination lights up the red "重试连麦" state
    controller.stopCall({
      skipBye: true,
      reasonText: '实时语音握手超时，已保留文字频道。',
      asError: true,
    });
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().errorMessage).toBe('实时语音握手超时，已保留文字频道。');

    // Normal hangup returns cleanly to idle
    controller.stopCall({ skipBye: true });
    expect(controller.getState().status).toBe('idle');
    expect(controller.getState().errorMessage).toBeNull();
    expect(states.length).toBeGreaterThanOrEqual(2);
    controller.dispose();
  });

  it('N-20: ClientSessionOrchestrator.setHidden(true) does not preempt VoiceSessionController via skipBye releaseHardwareOnBackground', () => {
    const orchestrator = new ClientSessionOrchestrator({
      wsUrl: 'ws://127.0.0.1:4100/ws',
      voiceWsUrl: 'ws://127.0.0.1:4100/ws/voice',
      scene: createStubScenePort(),
    });

    const releaseSpy = vi.spyOn(
      orchestrator.getVoiceController(),
      'releaseHardwareOnBackground',
    );

    // visibilitychange -> setHidden(true) must NOT prematurely invoke skipBye releaseHardwareOnBackground
    orchestrator.setHidden(true);
    expect(releaseSpy).not.toHaveBeenCalled();

    // Explicit pagehide fallback still releases hardware
    orchestrator.releaseHardwareOnBackground();
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    orchestrator.dispose();
  });
});
