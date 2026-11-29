import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appendResult, readLedger, isFlaky } from '../src/ledger.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const FLIP = fileURLToPath(new URL('./fixtures/flip.js', import.meta.url));

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function invoke(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

function jsonStdout(result) {
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

function errorStdout(result) {
  assert.equal(result.stdout, '');
  const payload = JSON.parse(result.stderr);
  assert.equal(typeof payload.error, 'string');
  return payload.error;
}

function flakyLedger(path) {
  appendResult(path, { testId: 'flaky-case', ok: true, seed: 1, evidence: 'pass' });
  appendResult(path, { testId: 'flaky-case', ok: false, seed: 2, evidence: 'fail' });
  return path;
}

test('cli prints usage and exits 0 for help invocations', () => {
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const result = invoke(args);
    assert.equal(result.status, 0, args.join(' '));
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /ratchet run --ledger <path>/);
    assert.match(result.stdout, /ratchet report \[--soft\] <ledger>/);
    assert.match(result.stdout, /ratchet quarantine <ledger> <dir>/);
  }
});

test('cli run executes the fixture, prints JSON and records entries', (t) => {
  const dir = tempDir(t);
  const ledger = join(dir, 'ledger.jsonl');

  const result = invoke([
    'run', '--ledger', ledger, '--runs', '2', '--', process.execPath, FLIP,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = jsonStdout(result);
  assert.match(payload.runId, /^ratchet-[0-9a-z]+-\d+-\d+$/);
  assert.equal(payload.entries.length, 4);
  assert.deepEqual(payload.entries.map((entry) => [entry.testId, entry.ok]), [
    ['stable-case', true],
    ['flaky-case', false],
    ['stable-case', true],
    ['flaky-case', true],
  ]);

  const stored = readLedger(ledger);
  assert.deepEqual(stored.errors, []);
  assert.deepEqual(stored.entries, payload.entries);
  assert.equal(isFlaky(stored.entries, 'flaky-case'), true);
});

test('cli run accepts --flag=value syntax', (t) => {
  const dir = tempDir(t);
  const ledger = join(dir, 'ledger.jsonl');
  const result = invoke([
    'run', `--ledger=${ledger}`, '--runs=1', '--', process.execPath, FLIP,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = jsonStdout(result);
  assert.equal(payload.entries.length, 2);
  assert.equal(existsSync(ledger), true);
});

test('cli report exits 1 for flaky ledgers and 0 with --soft', (t) => {
  const dir = tempDir(t);
  const ledger = flakyLedger(join(dir, 'flaky.jsonl'));

  const strict = invoke(['report', ledger]);
  assert.equal(strict.status, 1, strict.stderr);
  const summary = jsonStdout(strict);
  assert.equal(summary.total, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.flaky.map((item) => item.testId), ['flaky-case']);
  assert.deepEqual(summary.stable, []);
  assert.deepEqual(summary.errors, []);

  const soft = invoke(['report', '--soft', ledger]);
  assert.equal(soft.status, 0, soft.stderr);
  assert.deepEqual(jsonStdout(soft), summary);
});

test('cli report exits 0 for stable, missing and empty ledgers', (t) => {
  const dir = tempDir(t);
  const stable = join(dir, 'stable.jsonl');
  appendResult(stable, { testId: 'only-pass', ok: true });
  const stableResult = invoke(['report', stable]);
  assert.equal(stableResult.status, 0, stableResult.stderr);
  assert.deepEqual(jsonStdout(stableResult).flaky, []);

  const missing = invoke(['report', join(dir, 'does-not-exist.jsonl')]);
  assert.equal(missing.status, 0, missing.stderr);
  assert.deepEqual(jsonStdout(missing), {
    total: 0,
    passed: 0,
    failed: 0,
    flaky: [],
    stable: [],
    errors: [],
  });
});

test('cli report surfaces corrupt ledger lines with line numbers', (t) => {
  const dir = tempDir(t);
  const ledger = join(dir, 'ledger.jsonl');
  writeFileSync(
    ledger,
    [
      JSON.stringify({ testId: 'flaky-case', ok: true }),
      JSON.stringify({ testId: 'flaky-case', ok: false }),
      '{broken',
    ].join('\n') + '\n',
    'utf8',
  );

  const result = invoke(['report', ledger]);
  assert.equal(result.status, 1, result.stderr);
  const payload = jsonStdout(result);
  assert.equal(payload.total, 2);
  assert.equal(payload.errors.length, 1);
  assert.equal(payload.errors[0].line, 3);
  assert.ok(payload.errors[0].message.length > 0);
});

test('cli quarantine writes the quarantine JSON for flaky tests only', (t) => {
  const dir = tempDir(t);
  const ledger = flakyLedger(join(dir, 'ledger.jsonl'));
  appendResult(ledger, { testId: 'stable-case', ok: true });

  const target = join(dir, 'state');
  const result = invoke(['quarantine', ledger, target]);
  assert.equal(result.status, 0, result.stderr);
  const written = jsonStdout(result);
  assert.equal(written.version, 1);
  assert.deepEqual(written.entries.map((entry) => entry.testId), ['flaky-case']);
  assert.match(written.entries[0].reason, /flaky: 1 passes and 1 fails/);
  assert.deepEqual(
    JSON.parse(readFileSync(join(target, 'ratchet.quarantine.json'), 'utf8')),
    written,
  );
});

test('cli error cases exit 1 with a JSON error on stderr', (t) => {
  const dir = tempDir(t);
  const ledger = join(dir, 'ledger.jsonl');
  const cases = [
    [['bogus'], 'unknown command: bogus'],
    [['run', '--ledger', ledger], 'run requires -- before the test command'],
    [['run', '--', process.execPath, FLIP], 'run requires --ledger <path>'],
    [['run', '--ledger', ledger, '--'], 'run requires a command after --'],
    [['run', '--ledger', ledger, '--runs', '0', '--', process.execPath, FLIP],
      '--runs must be a positive integer'],
    [['run', '--ledger', ledger, '--runs', 'two', '--', process.execPath, FLIP],
      '--runs must be a positive integer'],
    [['run', '--ledger', '--', process.execPath, FLIP], 'missing value for --ledger'],
    [['report'], 'report requires a ledger path'],
    [['quarantine', ledger], 'quarantine requires <ledger> <dir>'],
  ];

  for (const [args, message] of cases) {
    const result = invoke(args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(errorStdout(result), message, args.join(' '));
  }
});
