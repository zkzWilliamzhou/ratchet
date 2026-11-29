import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendResult, readLedger } from '../src/ledger.js';
import { quarantine, verifyQuarantine } from '../src/quarantine.js';

const DAY_MS = 86400000;
const FILE_NAME = 'ratchet.quarantine.json';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-quarantine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function daysAgo(days, now = Date.now()) {
  return new Date(now - days * DAY_MS).toISOString();
}

function writeQuarantineFile(dir, data) {
  const target = join(dir, FILE_NAME);
  writeFileSync(target, `${JSON.stringify(data)}\n`, 'utf8');
  return target;
}

function record(testId, ok, seed, evidence = '') {
  return { testId, ok, seed, clockOffset: 0, evidence };
}

test('quarantine() writes correct JSON for flaky tests only', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  const targetDir = join(dir, 'state');

  appendResult(ledgerPath, record('flaky-case', true, 1, 'observed pass'));
  appendResult(ledgerPath, record('flaky-case', false, 2, 'observed fail'));
  appendResult(ledgerPath, record('stable-case', true, 1, 'stable line'));

  const written = quarantine(ledgerPath, targetDir);
  const target = join(targetDir, FILE_NAME);
  assert.equal(existsSync(target), true);
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), written);

  assert.equal(written.version, 1);
  assert.ok(Number.isFinite(Date.parse(written.generatedAt)));
  assert.equal(written.entries.length, 1);
  assert.equal(written.entries[0].testId, 'flaky-case');
  assert.equal(
    written.entries[0].reason,
    'flaky: 1 passes and 1 fails across seeds [1, 2]',
  );
  assert.deepEqual(written.entries[0].evidence, ['observed pass', 'observed fail']);
  assert.equal(written.entries[0].createdAt, written.generatedAt);
});

test('quarantine() writes an empty list for missing or all-stable ledgers', (t) => {
  const dir = tempDir(t);

  const empty = quarantine(join(dir, 'no-ledger.jsonl'), join(dir, 'empty-state'));
  assert.deepEqual(empty.entries, []);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'empty-state', FILE_NAME), 'utf8')), empty);

  const stableLedger = join(dir, 'stable.jsonl');
  appendResult(stableLedger, record('stable-a', true, 1));
  appendResult(stableLedger, record('stable-b', false, 1));
  const stable = quarantine(stableLedger, join(dir, 'stable-state'));
  assert.deepEqual(stable.entries, []);
});

test('quarantine() reuses recent createdAt values and drops expired prior entries', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  appendResult(ledgerPath, record('keep', true, 1));
  appendResult(ledgerPath, record('keep', false, 2));
  appendResult(ledgerPath, record('new', true, 1));
  appendResult(ledgerPath, record('new', false, 2));

  const now = Date.now();
  const recent = new Date(now - 1000).toISOString();
  writeQuarantineFile(dir, {
    version: 1,
    generatedAt: daysAgo(2, now),
    entries: [
      { testId: 'keep', createdAt: recent, reason: 'previous', evidence: [] },
      { testId: 'gone', createdAt: recent, reason: 'previous', evidence: [] },
      { testId: 'new', createdAt: daysAgo(10, now), reason: 'previous', evidence: [] },
    ],
  });

  const written = quarantine(ledgerPath, dir, { maxAgeDays: 1 });
  assert.deepEqual(written.entries.map((entry) => entry.testId), ['keep', 'new']);
  assert.equal(written.entries[0].createdAt, recent);
  assert.equal(written.entries[1].createdAt, written.generatedAt);
});

test('verifyQuarantine classifies active, expired and unknown entries', (t) => {
  const dir = tempDir(t);
  const ledger = [
    record('flaky', true, 1),
    record('flaky', false, 2),
    record('old-flaky', true, 1),
    record('old-flaky', false, 2),
    record('stable', true, 1),
  ];
  const now = Date.now();
  writeQuarantineFile(dir, {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    maxAgeDays: 14,
    entries: [
      { testId: 'flaky', createdAt: daysAgo(1, now) },
      { testId: 'stable', createdAt: daysAgo(1, now) },
      { testId: 'old-flaky', createdAt: daysAgo(100, now) },
      { testId: 'ghost', createdAt: daysAgo(1, now) },
      null,
      { reason: 'missing test id' },
    ],
  });

  const expected = {
    active: ['flaky'],
    expired: ['stable', 'old-flaky'],
    unknown: ['ghost'],
  };
  assert.deepEqual(verifyQuarantine(dir, ledger), expected);
  assert.deepEqual(verifyQuarantine(dir, { entries: ledger }), expected);
});

test('verifyQuarantine honours maxAgeDays from the quarantine file', (t) => {
  const dir = tempDir(t);
  const ledger = [record('t', true, 1), record('t', false, 2)];
  const createdAt = daysAgo(10);

  writeQuarantineFile(dir, {
    version: 1,
    generatedAt: new Date().toISOString(),
    maxAgeDays: 30,
    entries: [{ testId: 't', createdAt }],
  });
  assert.deepEqual(verifyQuarantine(dir, ledger), {
    active: ['t'],
    expired: [],
    unknown: [],
  });

  writeQuarantineFile(dir, {
    version: 1,
    generatedAt: new Date().toISOString(),
    maxAgeDays: 5,
    entries: [{ testId: 't', createdAt }],
  });
  assert.deepEqual(verifyQuarantine(dir, ledger), {
    active: [],
    expired: ['t'],
    unknown: [],
  });

  writeQuarantineFile(dir, {
    version: 1,
    generatedAt: new Date().toISOString(),
    maxAgeDays: 'not-a-number',
    entries: [{ testId: 't', createdAt }],
  });
  assert.deepEqual(verifyQuarantine(dir, ledger).active, ['t']);
});

test('verifyQuarantine handles missing and malformed quarantine files', (t) => {
  const dir = tempDir(t);
  const empty = { active: [], expired: [], unknown: [] };

  assert.deepEqual(verifyQuarantine(dir, [record('t', true, 1)]), empty);

  writeFileSync(join(dir, FILE_NAME), '{ not json', 'utf8');
  assert.deepEqual(verifyQuarantine(dir, [record('t', true, 1)]), empty);

  writeFileSync(join(dir, FILE_NAME), JSON.stringify({ entries: 'nope' }), 'utf8');
  assert.deepEqual(verifyQuarantine(dir, [record('t', true, 1)]), empty);
});

test('a corrupt quarantine file fails safe: no entry is treated as active or suppressed', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  appendResult(ledgerPath, record('flaky', true, 1));
  appendResult(ledgerPath, record('flaky', false, 2));

  for (const text of ['{ not json', '', 'null', '{"entries":{}}']) {
    writeFileSync(join(dir, FILE_NAME), text, 'utf8');
    assert.deepEqual(verifyQuarantine(dir, readLedger(ledgerPath).entries), {
      active: [], expired: [], unknown: [],
    });
  }

  // Regenerating from the ledger restores a valid, visible quarantine entry.
  const rebuilt = quarantine(ledgerPath, dir);
  assert.deepEqual(rebuilt.entries.map((entry) => entry.testId), ['flaky']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, FILE_NAME), 'utf8')), rebuilt);
});
