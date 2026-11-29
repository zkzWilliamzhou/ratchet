import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, summarize } from './ledger.js';

const DAY_MS = 86400000;
const FILE_NAME = 'ratchet.quarantine.json';
const DEFAULT_MAX_AGE_DAYS = 14;

function quarantinePath(dir) {
  return join(dir, FILE_NAME);
}

function ageMs(createdAt, now) {
  const time = Date.parse(createdAt);
  return Number.isFinite(time) ? now - time : 0;
}

function readQuarantine(dir) {
  const path = quarantinePath(dir);
  if (!existsSync(path)) return { entries: [], maxAgeDays: undefined };
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'));
    return {
      entries: Array.isArray(data?.entries) ? data.entries : [],
      maxAgeDays: Number.isFinite(data?.maxAgeDays) ? data.maxAgeDays : undefined,
    };
  } catch {
    return { entries: [], maxAgeDays: undefined };
  }
}

function countRuns(list) {
  const counts = new Map();
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.testId === undefined || entry.testId === null || entry.runId === undefined || entry.runId === null) continue;
    const testId = String(entry.testId);
    let ids = counts.get(testId);
    if (ids === undefined) {
      ids = new Set();
      counts.set(testId, ids);
    }
    ids.add(String(entry.runId));
  }
  return new Map([...counts].map(([testId, ids]) => [testId, ids.size]));
}

export function quarantine(ledgerPath, dir, options = {}) {
  const previous = readQuarantine(dir);
  const maxAgeDays = options?.maxAgeDays ?? previous.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const maxRuns = options?.maxRuns;
  const { flaky } = summarize(readLedger(ledgerPath));
  const generatedAt = new Date().toISOString();
  const now = Date.parse(generatedAt);
  const prior = new Map();

  for (const entry of previous.entries) {
    if (entry === null || typeof entry !== 'object' || entry.testId === undefined || entry.testId === null) continue;
    if (ageMs(entry.createdAt, now) > maxAgeDays * DAY_MS) continue;
    prior.set(String(entry.testId), entry);
  }

  const entries = flaky.map((test) => {
    const existing = prior.get(test.testId);
    const seeds = test.seeds.join(', ');
    const entry = {
      testId: test.testId,
      reason: `flaky: ${test.passes} passes and ${test.fails} fails across seeds [${seeds}]`,
      evidence: test.evidence,
      createdAt: existing?.createdAt ?? generatedAt,
    };
    const carriedMaxRuns = Number.isFinite(existing?.maxRuns) ? existing.maxRuns : undefined;
    const effectiveMaxRuns = Number.isFinite(maxRuns) ? maxRuns : carriedMaxRuns;
    if (effectiveMaxRuns !== undefined) entry.maxRuns = effectiveMaxRuns;
    return entry;
  });

  const written = { version: 1, generatedAt, maxAgeDays, entries };
  mkdirSync(dir, { recursive: true });
  writeFileSync(quarantinePath(dir), `${JSON.stringify(written, null, 2)}\n`, 'utf8');
  return written;
}

export function verifyQuarantine(dir, ledger, options = {}) {
  const { entries: quarantined, maxAgeDays: storedMaxAgeDays } = readQuarantine(dir);
  const maxAgeDays = options?.maxAgeDays ?? storedMaxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const flakyIds = new Set(summarize(ledger).flaky.map((test) => test.testId));
  const list = Array.isArray(ledger) ? ledger : (ledger?.entries ?? []);
  const knownIds = new Set(
    list
      .filter((entry) => entry !== null && typeof entry === 'object' && entry.testId !== undefined && entry.testId !== null)
      .map((entry) => String(entry.testId)),
  );
  const runCounts = countRuns(list);
  const result = { expired: [], active: [], unknown: [] };
  const now = Date.now();

  for (const entry of quarantined) {
    if (entry === null || typeof entry !== 'object' || entry.testId === undefined || entry.testId === null) continue;
    const testId = String(entry.testId);
    if (!knownIds.has(testId)) {
      result.unknown.push(testId);
    } else if (
      ageMs(entry.createdAt, now) > maxAgeDays * DAY_MS
      || !flakyIds.has(testId)
      || (runCounts.has(testId) && Number.isFinite(entry.maxRuns) && runCounts.get(testId) > entry.maxRuns)
    ) {
      result.expired.push(testId);
    } else {
      result.active.push(testId);
    }
  }

  return result;
}
