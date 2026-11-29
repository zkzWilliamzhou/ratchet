import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const EVIDENCE_LIMIT = 512;
const HIGH_SURROGATE = /[\uD800-\uDBFF]$/;

export function capEvidence(value) {
  const capped = String(value ?? '').slice(0, EVIDENCE_LIMIT);
  return HIGH_SURROGATE.test(capped) ? capped.slice(0, -1) : capped;
}

function normalise(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    throw new TypeError('ledger result must be an object');
  }
  if (result.testId === undefined || result.testId === null) {
    throw new TypeError('ledger result requires testId');
  }
  if (result.ok === undefined || result.ok === null) {
    throw new TypeError('ledger result requires ok');
  }
  return {
    runId: result.runId ?? null,
    testId: result.testId,
    ok: Boolean(result.ok),
    seed: result.seed ?? null,
    clockOffset: result.clockOffset ?? null,
    durationMs: result.durationMs ?? 0,
    at: result.at ?? new Date().toISOString(),
    evidence: capEvidence(result.evidence),
  };
}

export function appendResult(ledgerPath, result) {
  const entry = normalise(result);
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readLedger(ledgerPath) {
  const entries = [];
  const errors = [];
  if (!existsSync(ledgerPath)) return { entries, errors };

  const lines = readFileSync(ledgerPath, 'utf8').split('\n');
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();

  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim() === '') return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      errors.push({ line: index + 1, message: error.message });
      return;
    }
    try {
      entries.push(normalise(parsed));
    } catch (error) {
      errors.push({ line: index + 1, message: error.message });
    }
  });

  return { entries, errors };
}

export function summarize(ledger) {
  const entries = Array.isArray(ledger) ? ledger : (ledger?.entries ?? []);
  const byTest = new Map();
  let passed = 0;
  let failed = 0;

  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const testId = String(entry.testId);
    let state = byTest.get(testId);
    if (state === undefined) {
      state = { passes: 0, fails: 0, evidence: [], seeds: [], clockOffsets: [] };
      byTest.set(testId, state);
    }
    if (entry.ok) {
      state.passes += 1;
      passed += 1;
    } else {
      state.fails += 1;
      failed += 1;
    }
    if (entry.evidence !== undefined && entry.evidence !== null && String(entry.evidence) !== '') {
      state.evidence.push(String(entry.evidence));
    }
    pushUnique(state.seeds, entry.seed);
    pushUnique(state.clockOffsets, entry.clockOffset);
  }

  const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const ids = [...byTest.keys()].sort(byId);
  const flaky = [];
  const stable = [];

  for (const testId of ids) {
    const state = byTest.get(testId);
    if (state.passes > 0 && state.fails > 0) {
      flaky.push({
        testId,
        passes: state.passes,
        fails: state.fails,
        evidence: state.evidence.slice(0, 5),
        seeds: state.seeds,
        clockOffsets: state.clockOffsets,
      });
    } else {
      stable.push(testId);
    }
  }

  return { total: entries.length, passed, failed, flaky, stable };
}

function pushUnique(list, value) {
  if (value === undefined || value === null || list.includes(value)) return;
  list.push(value);
}

export function isFlaky(entries, testId) {
  const list = Array.isArray(entries) ? entries : (entries?.entries ?? []);
  let pass = false;
  let fail = false;
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || String(entry.testId) !== String(testId)) continue;
    if (entry.ok) pass = true;
    else fail = true;
  }
  return pass && fail;
}
