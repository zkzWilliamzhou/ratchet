import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRatchet, runAndRecord } from '../src/runner.js';
import { readLedger, summarize, isFlaky } from '../src/ledger.js';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const FLIP = fixture('flip.js');
const SILENT = fixture('silent.js');
const ENV_ECHO = fixture('env-echo.js');
const NOISE = fixture('noise.js');
const TAP_BARE = fixture('tap-bare.js');

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('createRatchet validates command, args, seeds, clockOffsets and env', () => {
  assert.throws(() => createRatchet(), {
    name: 'TypeError',
    message: /command must be a non-empty string/,
  });
  assert.throws(() => createRatchet({ command: '' }), TypeError);
  assert.throws(() => createRatchet({ command: '   ' }), TypeError);
  assert.throws(() => createRatchet({ command: 42 }), TypeError);

  assert.throws(() => createRatchet({ command: 'node', args: 'x' }), {
    name: 'TypeError',
    message: /args must be an array/,
  });
  for (const runs of [0, -1, 2.5, '3', Infinity]) {
    assert.throws(() => createRatchet({ command: 'node', runs }), {
      name: 'TypeError',
      message: /runs must be a positive integer/,
    });
  }
  assert.throws(() => createRatchet({ command: 'node', seeds: [] }), {
    name: 'TypeError',
    message: /seeds must be a non-empty array/,
  });
  assert.throws(() => createRatchet({ command: 'node', seeds: '1' }), TypeError);
  assert.throws(() => createRatchet({ command: 'node', clockOffsets: [] }), {
    name: 'TypeError',
    message: /clockOffsets must be a non-empty array/,
  });
  assert.throws(() => createRatchet({ command: 'node', clockOffsets: '0' }), TypeError);

  for (const env of [null, [], 'x', 7]) {
    assert.throws(() => createRatchet({ command: 'node', env }), {
      name: 'TypeError',
      message: /env must be an object/,
    });
  }

  assert.doesNotThrow(() => createRatchet({ command: 'node' }));
});

test('createRatchet rejects non-positive, non-finite and non-numeric timeouts', () => {
  // `undefined` is intentionally absent: it selects the 10 s default.
  for (const timeout of [0, -1, -0.5, Number.NaN, Infinity, -Infinity, '1000', null]) {
    assert.throws(() => createRatchet({ command: 'node', timeout }), {
      name: 'TypeError',
      message: /timeout must be a positive finite number/,
    });
  }
  assert.doesNotThrow(() => createRatchet({ command: 'node', timeout: 1 }));
});

test('run() injects seed, clock offset, run index and custom env vars', async () => {
  const ratchet = createRatchet({
    command: process.execPath,
    args: [ENV_ECHO],
    runs: 1,
    seeds: [7],
    clockOffsets: [3],
    env: { RATCHET_CUSTOM: 'xyz' },
  });

  const { entries } = await ratchet.run();
  assert.deepEqual(entries.map((entry) => entry.testId), [
    'seed-7',
    'offset-3',
    'run-0',
    'custom-xyz',
  ]);
  assert.ok(entries.every((entry) => entry.ok === true));
  assert.equal(entries[0].seed, 7);
  assert.equal(entries[0].clockOffset, 3);
});

test('caller env cannot override the injected RATCHET_* values', async () => {
  const ratchet = createRatchet({
    command: process.execPath,
    args: [ENV_ECHO],
    runs: 1,
    seeds: [42],
    clockOffsets: [7],
    env: {
      RATCHET_SEED: 'evil',
      RATCHET_CLOCK_OFFSET: 'evil',
      RATCHET_RUN: 'evil',
    },
  });
  const { entries } = await ratchet.run();
  assert.deepEqual(entries.map((entry) => entry.testId), [
    'seed-42', 'offset-7', 'run-0', 'custom-',
  ]);
  assert.equal(entries[0].seed, 42);
  assert.equal(entries[0].clockOffset, 7);
});

test('run() cycles through seeds and clock offsets across runs', async () => {
  const ratchet = createRatchet({
    command: process.execPath,
    args: [ENV_ECHO],
    runs: 4,
    seeds: [1, 2, 3],
    clockOffsets: [0, 5],
  });

  const { entries } = await ratchet.run();
  assert.equal(entries.length, 16);
  assert.deepEqual(entries.map((entry) => entry.seed), [
    1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 1, 1, 1, 1,
  ]);
  assert.deepEqual(entries.map((entry) => entry.clockOffset), [
    0, 0, 0, 0, 5, 5, 5, 5, 0, 0, 0, 0, 5, 5, 5, 5,
  ]);
  assert.deepEqual(entries.filter((_, i) => i % 4 === 2).map((entry) => entry.testId), [
    'run-0',
    'run-1',
    'run-2',
    'run-3',
  ]);
});

test('run() parses TAP ok and not ok lines into per-test entries', async () => {
  const ratchet = createRatchet({
    command: process.execPath,
    args: [FLIP],
    runs: 2,
    seeds: [1, 2],
  });

  const { runId, entries } = await ratchet.run();
  assert.deepEqual(entries.map((entry) => [entry.testId, entry.ok, entry.seed]), [
    ['stable-case', true, 1],
    ['flaky-case', false, 1],
    ['stable-case', true, 2],
    ['flaky-case', true, 2],
  ]);
  assert.ok(entries.every((entry) => entry.runId === runId));
  assert.ok(entries.every((entry) => typeof entry.durationMs === 'number'));
  assert.ok(entries.every((entry) => Number.isFinite(Date.parse(entry.at))));

  assert.equal(isFlaky(entries, 'flaky-case'), true);
  assert.equal(isFlaky(entries, 'stable-case'), false);
  assert.deepEqual(summarize(entries).flaky.map((item) => item.testId), ['flaky-case']);
});

test('run() falls back to numeric TAP step ids when names are absent', async () => {
  const ratchet = createRatchet({ command: process.execPath, args: [TAP_BARE], runs: 1 });
  const { entries } = await ratchet.run();
  assert.deepEqual(entries.map((entry) => [entry.testId, entry.ok]), [
    ['1', true],
    ['2', false],
  ]);
});

test('run() handles TAP directives, plan lines and unicode test ids without mangling them', async () => {
  const script = [
    "process.stdout.write([",
    "  'ok 1 - alpha',",
    "  'not ok 2 - beta # TODO later',",
    "  'ok 3 - skipme # SKIP not today',",
    "  '1..3',",
    "  'ok 4 - café ✓ 日本語 🚀',",
    "  'not ok 4 - café ✓ 日本語 🚀'",
    "].join('\\n') + '\\n');",
  ].join('\n');
  const { entries } = await createRatchet({
    command: process.execPath,
    args: ['-e', script],
    runs: 1,
    seeds: [1],
  }).run();

  assert.deepEqual(entries.map((entry) => [entry.testId, entry.ok]), [
    ['alpha', true],
    ['beta # TODO later', false],
    ['skipme # SKIP not today', true],
    ['café ✓ 日本語 🚀', true],
    ['café ✓ 日本語 🚀', false],
  ]);
  assert.equal(entries[0].evidence, '1..3');
  assert.deepEqual(summarize(entries).flaky.map((item) => item.testId), ['café ✓ 日本語 🚀']);
});

test('run() creates a synthetic default entry when no TAP output exists', async () => {
  const ratchet = createRatchet({
    command: process.execPath,
    args: [SILENT],
    runs: 2,
    seeds: [1, 2],
  });

  const { entries } = await ratchet.run();
  assert.deepEqual(entries.map((entry) => [entry.testId, entry.ok, entry.seed]), [
    ['default', false, 1],
    ['default', true, 2],
  ]);
  assert.ok(entries.every((entry) => entry.evidence === ''));
  assert.equal(isFlaky(entries, 'default'), true);
});

test('run() caps evidence from stdout, stderr, and spawn errors at 512 characters', async () => {
  const stdoutRun = await createRatchet({
    command: process.execPath,
    args: [NOISE],
    runs: 1,
    env: { NOISE_LEN: '2000' },
  }).run();
  assert.equal(stdoutRun.entries[0].evidence.length, 512);
  assert.match(stdoutRun.entries[0].evidence, /^X+$/);

  const stderrRun = await createRatchet({
    command: process.execPath,
    args: [NOISE],
    runs: 1,
    env: { NOISE_LEN: '2000', NOISE_STREAM: 'stderr' },
  }).run();
  assert.equal(stderrRun.entries[0].evidence.length, 512);
  assert.match(stderrRun.entries[0].evidence, /^X+$/);

  const errorRun = await createRatchet({
    command: join(tmpdir(), 'ratchet-no-such-binary-42'),
    runs: 1,
  }).run();
  assert.equal(errorRun.entries.length, 1);
  assert.equal(errorRun.entries[0].testId, 'default');
  assert.equal(errorRun.entries[0].ok, false);
  assert.match(errorRun.entries[0].evidence, /ENOENT/);
});

test('run() produces stable runId prefixes and monotonically increasing counters', async () => {
  const options = { command: process.execPath, args: [SILENT], runs: 1, seeds: [1] };
  const first = createRatchet(options);
  const second = createRatchet(options);

  const a = await first.run();
  const b = await first.run();
  const c = await second.run();

  assert.match(a.runId, /^ratchet-[0-9a-z]+-\d+-\d+$/);
  const [hashA, instanceA, counterA] = a.runId.split('-').slice(1);
  const [hashB, instanceB, counterB] = b.runId.split('-').slice(1);
  const [hashC, instanceC, counterC] = c.runId.split('-').slice(1);

  assert.equal(hashA, hashB);
  assert.equal(hashA, hashC);
  assert.equal(instanceA, instanceB);
  assert.notEqual(instanceA, instanceC);
  assert.equal(Number(counterB), Number(counterA) + 1);
  assert.equal(counterC, '1');
  assert.ok(a.entries.every((entry) => entry.runId === a.runId));
});

test('runAndRecord appends every run entry to the ledger', async (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'nested', 'ledger.jsonl');
  const options = { command: process.execPath, args: [FLIP], runs: 2, seeds: [1, 2] };

  const first = await runAndRecord(options, ledgerPath);
  const firstRead = readLedger(ledgerPath);
  assert.deepEqual(firstRead.errors, []);
  assert.deepEqual(firstRead.entries, first.entries);

  const second = await runAndRecord(options, ledgerPath);
  const secondRead = readLedger(ledgerPath);
  assert.deepEqual(secondRead.errors, []);
  assert.equal(secondRead.entries.length, 8);
  assert.deepEqual(secondRead.entries.slice(0, 4), first.entries);
  assert.deepEqual(secondRead.entries.slice(4), second.entries);
  assert.equal(readFileSync(ledgerPath, 'utf8').trimEnd().split('\n').length, 8);
});
