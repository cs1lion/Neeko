import { describe, expect, it, vi } from 'vitest';
import { DefaultTurnInterruptBus } from '../turn-interrupt-bus.js';

describe('DefaultTurnInterruptBus', () => {
  it('seals current turn on local barge-in without drifting ahead of server turnId', () => {
    const bus = new DefaultTurnInterruptBus(0);
    bus.resetSessionTurn(1);
    expect(bus.isStale(1)).toBe(false);

    // 3 rapid local barge-ins within 200ms on turn 1
    const e1 = bus.abortCurrentTurn('barge_in');
    const e2 = bus.abortCurrentTurn('barge_in');
    const e3 = bus.abortCurrentTurn('barge_in');

    expect(e1.abortedTurnId).toBe(1);
    expect(e2.abortedTurnId).toBe(1);
    expect(e3.abortedTurnId).toBe(1);
    expect(e3.minValidTurnId).toBe(2);

    // Turn 1 late packets are rejected, but server's next turn (2) is NOT dropped
    expect(bus.isStale(1)).toBe(true);
    expect(bus.isStale(2)).toBe(false);
    expect(bus.advanceTurn(2)).toBe(true);
    expect(bus.getCurrentTurnId()).toBe(2);
  });

  it('broadcasts interrupt events to all subscribers and supports unsubscribe', () => {
    const bus = new DefaultTurnInterruptBus(0);
    bus.resetSessionTurn(3);

    const stitcherListener = vi.fn();
    const choreoListener = vi.fn();
    const unsubStitcher = bus.subscribe(stitcherListener);
    bus.subscribe(choreoListener);

    bus.abortCurrentTurn('server_aborted', 4);
    expect(stitcherListener).toHaveBeenCalledWith({
      abortedTurnId: 3,
      nextTurnId: 4,
      minValidTurnId: 4,
      reason: 'server_aborted',
    });
    expect(choreoListener).toHaveBeenCalledTimes(1);
    expect(bus.getCurrentTurnId()).toBe(4);
    expect(bus.isStale(3)).toBe(true);
    expect(bus.isStale(4)).toBe(false);

    unsubStitcher();
    bus.abortCurrentTurn('error');
    expect(stitcherListener).toHaveBeenCalledTimes(1);
    expect(choreoListener).toHaveBeenCalledTimes(2);
  });

  it('resets cursors and notifies reset subscribers on voice.ready', () => {
    const bus = new DefaultTurnInterruptBus(0);
    const onReset = vi.fn();
    bus.subscribeReset(onReset);

    bus.advanceTurn(10);
    bus.abortCurrentTurn('barge_in');
    expect(bus.isStale(10)).toBe(true);

    // New session starts back at turnId 1
    bus.resetSessionTurn(1);
    expect(onReset).toHaveBeenCalledWith({ activeTurnId: 1 });
    expect(bus.getCurrentTurnId()).toBe(1);
    expect(bus.isStale(1)).toBe(false);
    expect(bus.isStale(0)).toBe(true);
  });

  it('lets the gateway echo of a local barge-in be ignored without skipping a server turn', () => {
    // Regression for the reported drift: client guessed `+= 1` on barge-in, then the
    // gateway's `voice.turn_aborted(turnId=N)` bumped it again, so the server's next
    // legitimate turn (N+1) was fenced away and Neeko went mute for that reply.
    const bus = new DefaultTurnInterruptBus(0);
    bus.resetSessionTurn(4);

    bus.abortCurrentTurn('barge_in');
    expect(bus.getCurrentTurnId()).toBe(4); // sealed, never guessed ahead

    // Gateway confirms the same turn it aborted: must not push the fence past turn 5.
    expect(bus.isStale(4)).toBe(true);
    expect(bus.isStale(5)).toBe(false);

    // Server's next legitimate turn still flows through.
    expect(bus.advanceTurn(5)).toBe(true);
    expect(bus.getCurrentTurnId()).toBe(5);
  });

  it('refuses to rewind on stale arrivals and clears listeners on dispose', () => {
    const bus = new DefaultTurnInterruptBus(0);
    bus.resetSessionTurn(7);
    const onInterrupt = vi.fn();
    bus.subscribe(onInterrupt);

    // Late packet for an already superseded turn cannot move the cursor backwards.
    expect(bus.advanceTurn(3)).toBe(false);
    expect(bus.getCurrentTurnId()).toBe(7);

    bus.dispose();
    bus.abortCurrentTurn('disconnect');
    expect(onInterrupt).not.toHaveBeenCalled();
  });
});
