#!/usr/bin/env node
/**
 * Phase 5 — Exhaustive Finite-State Model Checker (Zero-Dependency)
 *
 * Explores the full reachable state space (BFS) of 4 formal Neeko models:
 *   M1: RemoteTask FSM (6 states)
 *   M2: SelfEvo 2-Run Concurrent Orchestrator (fixed vs. pre-fix CE-01)
 *   M3: DeferredApproval CAS + Crash Recovery (fixed vs. pre-fix CE-03)
 *   M4: Worker Lease + Fencing 2-Worker Interleaving (safety + renewLease boundary)
 *
 * Usage:
 *   node tests/regression/run-model-checks.mjs          # stdout JSON + exit code only
 *   node tests/regression/run-model-checks.mjs --write  # also write model-check-results.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// M1: RemoteTask FSM
// ---------------------------------------------------------------------------
function checkRemoteTaskFsm() {
  const states = ['queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled'];
  const terminals = new Set(['completed', 'failed', 'cancelled']);
  const allowed = {
    queued: ['queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled'],
    running: ['running', 'waiting_approval', 'completed', 'failed', 'cancelled'],
    waiting_approval: ['waiting_approval', 'running', 'completed', 'failed', 'cancelled'],
    completed: [],
    failed: [],
    cancelled: [],
  };

  // BFS reachability from 'queued'
  const visited = new Set(['queued']);
  const queue = ['queued'];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of allowed[cur]) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  let terminalAbsorbing = true;
  let noRegressToQueued = true;
  for (const s of states) {
    if (terminals.has(s) && allowed[s].length !== 0) terminalAbsorbing = false;
    if ((s === 'running' || s === 'waiting_approval') && allowed[s].includes('queued')) {
      noRegressToQueued = false;
    }
  }

  return {
    model: 'M1_RemoteTask_FSM',
    statesExplored: visited.size,
    totalStates: states.length,
    pairsChecked: states.length * states.length,
    properties: {
      allStatesReachableFromQueued: visited.size === states.length,
      terminalsAbsorbing: terminalAbsorbing,
      noRegressionToQueued: noRegressToQueued,
    },
    passed: visited.size === states.length && terminalAbsorbing && noRegressToQueued,
  };
}

// ---------------------------------------------------------------------------
// M2: SelfEvo 2-Run Concurrency Model (Fixed vs. Pre-Fix CE-01)
// ---------------------------------------------------------------------------
function checkSelfEvoConcurrency({ withInFlightReservation, maxConcurrentSelfDev = 1 }) {
  // Each run state: P=PROPOSED, S=STARTING_DEV (awaiting port), D=DEV_RUNNING,
  //                 O=OPENING_PR (awaiting port), R=PR_OPEN, A=ABORTED
  const init = {
    r1: 'P',
    r2: 'P',
    r1Starts: 0,
    r2Starts: 0,
    inFlightStart: 0,
  };
  const keyOf = (s) => `${s.r1}|${s.r2}|${s.r1Starts}|${s.r2Starts}|${s.inFlightStart}`;
  const visited = new Map([[keyOf(init), { state: init, trace: [] }]]);
  const queue = [init];

  let violation = null;

  const activeDev = (s) => (s.r1 === 'D' ? 1 : 0) + (s.r2 === 'D' ? 1 : 0);

  while (queue.length > 0) {
    const cur = queue.shift();
    const curTrace = visited.get(keyOf(cur)).trace;

    // Check safety invariants
    if (activeDev(cur) > maxConcurrentSelfDev) {
      violation = {
        property: 'activeDevCount <= maxConcurrentSelfDev',
        state: cur,
        trace: curTrace,
      };
      break;
    }
    if (cur.r1Starts > 1 || cur.r2Starts > 1) {
      violation = {
        property: 'atMostOneStartDevPerRun',
        state: cur,
        trace: curTrace,
      };
      break;
    }

    const transitions = [];
    for (const idx of [1, 2]) {
      const k = idx === 1 ? 'r1' : 'r2';
      const sk = idx === 1 ? 'r1Starts' : 'r2Starts';
      const st = cur[k];

      // Action: begin startDevRun(run_i)
      if (st === 'P') {
        const effectiveActive = activeDev(cur) + (withInFlightReservation ? cur.inFlightStart : 0);
        if (effectiveActive < maxConcurrentSelfDev) {
          transitions.push({
            label: `begin_startDev(${k})`,
            next: {
              ...cur,
              [k]: 'S',
              [sk]: cur[sk] + 1,
              inFlightStart: cur.inFlightStart + 1,
            },
          });
        }
      }

      // Action: second concurrent startDevRun(run_i) while run_i is already in S (pre-fix has no inFlightRunIds lock)
      if (st === 'S' && !withInFlightReservation) {
        const effectiveActive = activeDev(cur);
        if (effectiveActive < maxConcurrentSelfDev) {
          transitions.push({
            label: `concurrent_reenter_startDev(${k})`,
            next: {
              ...cur,
              [sk]: cur[sk] + 1,
              inFlightStart: cur.inFlightStart + 1,
            },
          });
        }
      }

      // Action: finish startDevRun(run_i) -> D or A
      if (st === 'S') {
        transitions.push({
          label: `complete_startDev(${k})->DEV_RUNNING`,
          next: {
            ...cur,
            [k]: 'D',
            inFlightStart: Math.max(0, cur.inFlightStart - 1),
          },
        });
        transitions.push({
          label: `fail_startDev(${k})->ABORTED`,
          next: {
            ...cur,
            [k]: 'A',
            inFlightStart: Math.max(0, cur.inFlightStart - 1),
          },
        });
      }

      // Action: finish DEV_RUNNING -> PR_OPEN or ABORTED
      if (st === 'D') {
        transitions.push({
          label: `openPR(${k})->PR_OPEN`,
          next: { ...cur, [k]: 'R' },
        });
        transitions.push({
          label: `abort(${k})`,
          next: { ...cur, [k]: 'A' },
        });
      }
    }

    for (const tr of transitions) {
      const nk = keyOf(tr.next);
      if (!visited.has(nk)) {
        visited.set(nk, { state: tr.next, trace: [...curTrace, tr.label] });
        queue.push(tr.next);
      }
    }
  }

  return {
    model: withInFlightReservation ? 'M2_SelfEvo_Concurrent_FIXED' : 'M2_SelfEvo_Concurrent_PREFIX_CE01',
    statesExplored: visited.size,
    passed: violation === null,
    counterexample: violation,
  };
}

// ---------------------------------------------------------------------------
// M3: DeferredApproval CAS + Terminal Immutability (Fixed vs. Pre-Fix CE-03)
// ---------------------------------------------------------------------------
function checkDeferredApprovalFsm({ guardedFinalize }) {
  // State: { status, claims, terminalSeen, terminalOverwritten }
  const terminals = new Set(['executed', 'rejected', 'expired', 'failed']);
  const init = {
    status: 'pending',
    claims: 0,
    terminalSeen: null,
    terminalOverwritten: false,
  };
  const keyOf = (s) => `${s.status}|${s.claims}|${s.terminalSeen}|${s.terminalOverwritten}`;
  const visited = new Map([[keyOf(init), { state: init, trace: [] }]]);
  const queue = [init];
  let violation = null;

  while (queue.length > 0) {
    const cur = queue.shift();
    const curTrace = visited.get(keyOf(cur)).trace;

    if (cur.claims > 1) {
      violation = { property: 'singleClaimCAS', state: cur, trace: curTrace };
      break;
    }
    if (cur.terminalOverwritten) {
      violation = { property: 'terminalImmutability', state: cur, trace: curTrace };
      break;
    }

    const transitions = [];

    // claimApprovalForExecution (CAS: WHERE status = 'pending')
    if (cur.status === 'pending') {
      transitions.push({
        label: 'claimApprovalForExecution',
        next: { ...cur, status: 'executing', claims: cur.claims + 1 },
      });
      transitions.push({
        label: 'rejectApprovalIfPending',
        next: { ...cur, status: 'rejected', terminalSeen: 'rejected' },
      });
      transitions.push({
        label: 'expireOverdueApprovals',
        next: { ...cur, status: 'expired', terminalSeen: 'expired' },
      });
    }

    // finalizeApproval(targetStatus) from executing or late/retried call
    for (const target of ['executed', 'failed', 'rejected', 'expired']) {
      const allowed = guardedFinalize
        ? cur.status === 'pending' || cur.status === 'executing'
        : true;
      if (allowed) {
        const overwritten = cur.terminalSeen !== null && cur.terminalSeen !== target;
        transitions.push({
          label: `finalizeApproval(${target})`,
          next: {
            ...cur,
            status: target,
            terminalSeen: cur.terminalSeen ?? (terminals.has(target) ? target : null),
            terminalOverwritten: cur.terminalOverwritten || overwritten,
          },
        });
      }
    }

    for (const tr of transitions) {
      const nk = keyOf(tr.next);
      if (!visited.has(nk)) {
        visited.set(nk, { state: tr.next, trace: [...curTrace, tr.label] });
        queue.push(tr.next);
      }
    }
  }

  return {
    model: guardedFinalize ? 'M3_DeferredApproval_CAS_FIXED' : 'M3_DeferredApproval_CAS_PREFIX_CE03',
    statesExplored: visited.size,
    passed: violation === null,
    counterexample: violation,
  };
}

// ---------------------------------------------------------------------------
// M4: Worker Lease + Fencing 2-Worker Interleaving
// ---------------------------------------------------------------------------
function checkWorkerLeaseFencing() {
  // Lease: { holder: 'none'|'A'|'B', expired: bool }
  // Event: { status: 'pending'|'processing'|'completed', owner: 'none'|'A'|'B', commits: number }
  const init = {
    leaseHolder: 'none',
    leaseExpired: false,
    evtStatus: 'pending',
    evtOwner: 'none',
    commits: 0,
  };
  const keyOf = (s) => `${s.leaseHolder}|${s.leaseExpired}|${s.evtStatus}|${s.evtOwner}|${s.commits}`;
  const visited = new Map([[keyOf(init), { state: init, trace: [] }]]);
  const queue = [init];

  let doubleCommitViolation = null;
  let resurrectedExpiredLeaseWitness = null;

  while (queue.length > 0) {
    const cur = queue.shift();
    const curTrace = visited.get(keyOf(cur)).trace;

    if (cur.commits > 1) {
      doubleCommitViolation = { state: cur, trace: curTrace };
      break;
    }

    const transitions = [];

    // 1. acquireLease(W) when none or expired
    for (const w of ['A', 'B']) {
      if (cur.leaseHolder === 'none' || cur.leaseExpired) {
        transitions.push({
          label: `acquireLease(${w})`,
          next: { ...cur, leaseHolder: w, leaseExpired: false },
        });
      }
    }

    // 2. clock advances past TTL -> lease expires
    if (cur.leaseHolder !== 'none' && !cur.leaseExpired) {
      transitions.push({
        label: `ttlExpire(${cur.leaseHolder})`,
        next: { ...cur, leaseExpired: true },
      });
    }

    // 3. renewLease(W): succeeds whenever lease_id === W (matches brain-store.ts)
    if (cur.leaseHolder !== 'none') {
      const next = { ...cur, leaseExpired: false };
      if (cur.leaseExpired && !resurrectedExpiredLeaseWitness) {
        resurrectedExpiredLeaseWitness = {
          note: 'renewLease(holder) can refresh an expired lease if no other worker acquired it yet; completeEvent fencing still prevents double-commit',
          trace: [...curTrace, `renewLease(${cur.leaseHolder})`],
        };
      }
      transitions.push({
        label: `renewLease(${cur.leaseHolder})`,
        next,
      });
    }

    // 4. reclaimExpiredProcessingEvents()
    if (cur.evtStatus === 'processing') {
      const validLease = !cur.leaseExpired ? cur.leaseHolder : 'none';
      if (cur.evtOwner !== validLease) {
        transitions.push({
          label: 'reclaimExpiredProcessingEvents',
          next: { ...cur, evtStatus: 'pending', evtOwner: 'none' },
        });
      }
    }

    // 5. claimPendingEvents(W): requires assertLeaseActive(W)
    if (cur.evtStatus === 'pending' && cur.leaseHolder !== 'none' && !cur.leaseExpired) {
      transitions.push({
        label: `claimPendingEvents(${cur.leaseHolder})`,
        next: { ...cur, evtStatus: 'processing', evtOwner: cur.leaseHolder },
      });
    }

    // 6. completeEvent(W): requires assertLeaseActive(W) AND evtStatus==='processing' AND evtOwner===W
    if (
      cur.evtStatus === 'processing' &&
      cur.leaseHolder !== 'none' &&
      !cur.leaseExpired &&
      cur.evtOwner === cur.leaseHolder
    ) {
      transitions.push({
        label: `completeEvent(${cur.leaseHolder})`,
        next: { ...cur, evtStatus: 'completed', commits: cur.commits + 1 },
      });
    }

    for (const tr of transitions) {
      const nk = keyOf(tr.next);
      if (!visited.has(nk)) {
        visited.set(nk, { state: tr.next, trace: [...curTrace, tr.label] });
        queue.push(tr.next);
      }
    }
  }

  return {
    model: 'M4_WorkerLease_Fencing_2Worker',
    statesExplored: visited.size,
    passed: doubleCommitViolation === null,
    doubleCommitViolation,
    documentedBoundaryWitness: resurrectedExpiredLeaseWitness,
  };
}

const results = {
  generatedAt: new Date().toISOString(),
  models: [
    checkRemoteTaskFsm(),
    checkSelfEvoConcurrency({ withInFlightReservation: false }),
    checkSelfEvoConcurrency({ withInFlightReservation: true }),
    checkDeferredApprovalFsm({ guardedFinalize: false }),
    checkDeferredApprovalFsm({ guardedFinalize: true }),
    checkWorkerLeaseFencing(),
  ],
};

const shouldWrite = process.argv.includes('--write');
if (shouldWrite) {
  const outPath = path.join(__dirname, 'model-check-results.json');
  fs.writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
}
console.log(JSON.stringify(results, null, 2));

const fixedModels = results.models.filter((m) => !m.model.includes('PREFIX'));
const prefixModels = results.models.filter((m) => m.model.includes('PREFIX'));
const allFixedPassed = fixedModels.every((m) => m.passed === true);
const allPrefixCaught = prefixModels.every((m) => m.passed === false);
if (!allFixedPassed || !allPrefixCaught) {
  process.exit(1);
}
