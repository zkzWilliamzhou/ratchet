#!/usr/bin/env node
// Ratchet hot-path benchmark. Run with: node bench.mjs
import { performance } from 'node:perf_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendResult, readLedger, summarize } from './src/index.js';

const ENTRIES = 1_000;
const READ_ITERATIONS = 200;
const SUMMARIZE_ITERATIONS = 1_000;

let sink;

function measure(label, iterations, fn, warmupOverrides) {
  const warmup = warmupOverrides ?? Math.min(500, Math.max(1, Math.floor(iterations / 20)));
  for (let i = 0; i < warmup; i++) sink = fn(i);
  const start = performance.now();
  for (let i = 0; i < iterations; i++) sink = fn(i);
  const elapsed = performance.now() - start;
  const meanMs = elapsed / iterations;
  console.log(
    `${label.padEnd(22)} iterations=${String(iterations).padStart(6)} ` +
      `total=${elapsed.toFixed(2)}ms mean/ms=${meanMs.toFixed(6)} ops/sec=${(1000 / meanMs).toFixed(0)}`,
  );
  return { label, iterations, elapsed, meanMs };
}

function makeEntry(i) {
  return {
    runId: `bench-run-${i % 10}`,
    testId: `suite/case-${i % 40}`,
    ok: i % 7 !== 0,
    seed: (i % 5) + 1,
    clockOffset: (i % 3) * 100,
    durationMs: i % 13,
    at: new Date(1_700_000_000_000 + i).toISOString(),
    evidence: `line ${i}: expected value to be stable across seeds`,
  };
}

const dir = mkdtempSync(join(tmpdir(), 'ratchet-bench-'));
const ledgerPath = join(dir, 'ledger.jsonl');

try {
  console.log(`ratchet bench — node ${process.version} — ${ENTRIES}-entry ledger`);
  // Warm up on a scratch ledger so the measured file contains exactly ENTRIES lines.
  for (let i = 0; i < 50; i++) appendResult(join(dir, 'warmup.jsonl'), makeEntry(i));
  measure('appendResult(1 line)', ENTRIES, (i) => {
    appendResult(ledgerPath, makeEntry(i));
    return true;
  }, 0);

  const loaded = readLedger(ledgerPath);
  if (loaded.errors.length !== 0 || loaded.entries.length !== ENTRIES) {
    throw new Error(`ledger sanity check failed: ${loaded.entries.length} entries, ${loaded.errors.length} errors`);
  }
  measure('readLedger(1000)', READ_ITERATIONS, () => readLedger(ledgerPath));
  measure('summarize(1000)', SUMMARIZE_ITERATIONS, () => summarize(loaded.entries));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (!sink || typeof sink !== 'object') throw new Error('unexpected benchmark sink');
