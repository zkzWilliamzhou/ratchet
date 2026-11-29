import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendResult, readLedger, summarize, isFlaky } from '../src/ledger.js';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const fixedAt = '2026-01-02T03:04:05.000Z';

function result(overrides = {}) {
  return {
    runId: 'run-1',
    testId: 'case-a',
    ok: true,
    seed: 1,
    clockOffset: 0,
    durationMs: 12.5,
    at: fixedAt,
    evidence: 'an evidence line',
    ...overrides,
  };
}

test('appendResult writes one JSON line per result and readLedger round-trips it', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'nested', 'ledger.jsonl');

  appendResult(ledgerPath, result());
  appendResult(ledgerPath, result({ testId: 'case-b', ok: false, seed: 2 }));

  const raw = readFileSync(ledgerPath, 'utf8');
  assert.equal(raw.endsWith('\n'), true);
  assert.deepEqual(raw.trimEnd().split('\n').map((line) => Object.keys(JSON.parse(line))), [
    ['runId', 'testId', 'ok', 'seed', 'clockOffset', 'durationMs', 'at', 'evidence'],
    ['runId', 'testId', 'ok', 'seed', 'clockOffset', 'durationMs', 'at', 'evidence'],
  ]);

  const { entries, errors } = readLedger(ledgerPath);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], result());
  assert.deepEqual(entries[1], result({ testId: 'case-b', ok: false, seed: 2 }));
});

test('readLedger returns empty entries and errors when the file does not exist', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(readLedger(join(dir, 'missing.jsonl')), { entries: [], errors: [] });
});

test('readLedger collects corrupt lines with 1-based line numbers and keeps valid lines', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  const lines = [
    JSON.stringify(result({ testId: 'first' })),
    '{ this is not json',
    '',
    '[]',
    JSON.stringify({ ok: true }),
    JSON.stringify(result({ testId: 'last', ok: false })),
  ];
  writeFileSync(ledgerPath, `${lines.join('\n')}\n`, 'utf8');

  const { entries, errors } = readLedger(ledgerPath);
  assert.deepEqual(entries.map((entry) => entry.testId), ['first', 'last']);
  assert.deepEqual(errors.map((error) => error.line), [2, 4, 5]);
  for (const error of errors) {
    assert.equal(typeof error.message, 'string');
    assert.notEqual(error.message, '');
  }
  assert.match(errors[1].message, /ledger result must be an object/);
  assert.match(errors[2].message, /requires testId/);
});

test('readLedger tolerates CRLF endings and blank trailing lines', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  writeFileSync(
    ledgerPath,
    `${JSON.stringify(result({ testId: 'crlf' }))}\r\n\r\n`,
    'utf8',
  );

  const { entries, errors } = readLedger(ledgerPath);
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((entry) => entry.testId), ['crlf']);
});

test('normalisation applies defaults, coerces ok, and caps evidence at 512 characters', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  const longEvidence = 'z'.repeat(600);

  appendResult(ledgerPath, { testId: 'minimal', ok: 1, evidence: longEvidence });
  appendResult(ledgerPath, { testId: 'falsey', ok: 0 });

  const { entries } = readLedger(ledgerPath);
  assert.equal(entries.length, 2);

  assert.equal(entries[0].runId, null);
  assert.equal(entries[0].testId, 'minimal');
  assert.equal(entries[0].ok, true);
  assert.equal(entries[0].seed, null);
  assert.equal(entries[0].clockOffset, null);
  assert.equal(entries[0].durationMs, 0);
  assert.equal(entries[0].evidence.length, 512);
  assert.match(entries[0].evidence, /^z+$/);
  assert.ok(Number.isFinite(Date.parse(entries[0].at)));

  assert.equal(entries[1].ok, false);
  assert.equal(entries[1].evidence, '');
});

test('evidence truncation never leaves half of a unicode surrogate pair', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  appendResult(ledgerPath, {
    testId: 'unicode',
    ok: true,
    evidence: `${'x'.repeat(511)}🚀tail`,
  });

  const raw = readFileSync(ledgerPath, 'utf8');
  assert.equal(raw.includes('\\ud83d'), false);
  const { entries, errors } = readLedger(ledgerPath);
  assert.deepEqual(errors, []);
  assert.equal(entries[0].evidence, 'x'.repeat(511));
  assert.equal(entries[0].evidence.length, 511);
});

test('readLedger and summarize handle a multi-thousand-line ledger', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'huge.jsonl');
  for (let i = 0; i < 2000; i += 1) {
    appendResult(ledgerPath, {
      runId: `run-${i % 40}`,
      testId: `case-${i % 7}`,
      ok: i % 11 !== 0,
      seed: i % 3,
      evidence: `line ${i}`,
    });
  }

  const { entries, errors } = readLedger(ledgerPath);
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 2000);
  const summary = summarize(entries);
  assert.equal(summary.total, 2000);
  assert.equal(summary.flaky.length, 7);
  assert.ok(summary.flaky.every((item) => item.passes > 0 && item.fails > 0));
});

test('appendResult rejects invalid results without writing to the ledger', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  const invalid = [
    [null, /ledger result must be an object/],
    [[], /ledger result must be an object/],
    ['not-an-object', /ledger result must be an object/],
    [{}, /requires testId/],
    [{ testId: null, ok: true }, /requires testId/],
    [{ testId: 'x' }, /requires ok/],
    [{ testId: 'x', ok: null }, /requires ok/],
  ];

  for (const [value, message] of invalid) {
    assert.throws(() => appendResult(ledgerPath, value), { name: 'TypeError', message });
  }
  assert.equal(existsSync(ledgerPath), false);
});

test('summarize counts outcomes, deduplicates seed/offset evidence, and caps evidence list', (t) => {
  tempDir(t);
  const b = (ok, seed, clockOffset, evidence) => ({ testId: 'b', ok, seed, clockOffset, evidence });
  const entries = [
    b(true, 1, 0, 'b1'),
    b(false, 2, 10, 'b2'),
    b(true, 1, 0, 'b3'),
    b(true, 3, 20, 'b4'),
    b(true, 1, 0, 'b5'),
    b(true, 1, 0, 'b6'),
    { testId: 'a', ok: true, seed: 1, clockOffset: 0, evidence: '' },
    { testId: 'a', ok: true, seed: undefined, clockOffset: null },
    { testId: 'c', ok: false, seed: 3, clockOffset: 5, evidence: null },
    { testId: 'c', ok: false, seed: 3, clockOffset: 5, evidence: 'c1' },
  ];

  const summary = summarize(entries);
  assert.equal(summary.total, 10);
  assert.equal(summary.passed, 7);
  assert.equal(summary.failed, 3);
  assert.deepEqual(summary.flaky.map((item) => item.testId), ['b']);
  assert.deepEqual(summary.stable, ['a', 'c']);

  const flaky = summary.flaky[0];
  assert.equal(flaky.passes, 5);
  assert.equal(flaky.fails, 1);
  assert.deepEqual(flaky.seeds, [1, 2, 3]);
  assert.deepEqual(flaky.clockOffsets, [0, 10, 20]);
  assert.deepEqual(flaky.evidence, ['b1', 'b2', 'b3', 'b4', 'b5']);

  // The { entries } form used by readLedger must behave identically.
  assert.deepEqual(summarize({ entries }), summary);
});

test('summarize sorts flaky and stable ids lexicographically', (t) => {
  tempDir(t);
  const entries = [
    { testId: 'z', ok: true, evidence: 'z-pass' },
    { testId: 'm', ok: true },
    { testId: 'a', ok: false, evidence: 'a-fail' },
    { testId: 'z', ok: false },
    { testId: 'a', ok: true },
  ];

  const summary = summarize(entries);
  assert.deepEqual(summary.flaky.map((item) => item.testId), ['a', 'z']);
  assert.deepEqual(summary.stable, ['m']);
  assert.equal(summary.total, 5);
});

test('summarize handles empty or malformed ledgers without throwing', (t) => {
  tempDir(t);
  assert.deepEqual(summarize([]), { total: 0, passed: 0, failed: 0, flaky: [], stable: [] });
  assert.deepEqual(summarize(undefined), { total: 0, passed: 0, failed: 0, flaky: [], stable: [] });

  const summary = summarize({ entries: [null, 'bad', { testId: 'kept', ok: true }] });
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.stable, ['kept']);
  assert.deepEqual(summary.flaky, []);
});

test('isFlaky requires both an observed pass and fail for the same test id', (t) => {
  tempDir(t);
  const entries = [
    { testId: 'x', ok: true },
    { testId: 'x', ok: false },
    { testId: 'y', ok: true },
    { testId: 'z', ok: false },
    null,
    { ok: true },
  ];

  assert.equal(isFlaky(entries, 'x'), true);
  assert.equal(isFlaky(entries, 'y'), false);
  assert.equal(isFlaky(entries, 'z'), false);
  assert.equal(isFlaky(entries, 'nope'), false);
  assert.equal(isFlaky([], 'x'), false);
  assert.equal(isFlaky({ entries }, 'x'), true);
  assert.equal(isFlaky([{ testId: 7, ok: true }, { testId: 7, ok: false }], '7'), true);
});
