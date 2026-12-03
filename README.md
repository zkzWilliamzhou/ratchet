# Ratchet

> **Install note (2026-12-03):** the unscoped name on the public registry belongs to a different project. This repository is not published there. Source version is 0.1.0. Use the GitHub install command below until the scoped package `@zkzwilliamzhou/ratchet` is released.

A flaky-test detector and quarantine ledger. Ratchet re-runs any command with varied `RATCHET_SEED` and `RATCHET_CLOCK_OFFSET` values, records pass/fail evidence in an append-only JSONL ledger, and writes a machine-readable quarantine file. It is framework-agnostic: it works from exit codes and optional TAP-like `ok`/`not ok` lines.

Requires Node 20 or newer. Zero runtime dependencies.

## Install

```sh
npm install ./ratchet-0.1.0.tgz      # from a local pack
# or: npm installNone github:zkzWilliamzhou/ratchet            # when published
```

## CLI

```sh
ratchet run   --ledger ledger.jsonl [--runs N] -- <command> [args...]
ratchet report [--soft] ledger.jsonl
ratchet quarantine ledger.jsonl state-dir
ratchet --help
```

`ratchet run` executes `<command>` with `shell: false` and appends every observed result to the ledger. `ratchet report` prints a JSON summary containing `total`, `passed`, `failed`, `flaky`, `stable`, and `errors` (corrupt ledger lines are reported with 1-based line numbers, never silently skipped). `ratchet quarantine` regenerates `state-dir/ratchet.quarantine.json` from the flaky tests in the ledger.

Exit codes:

| Invocation | Exit 0 | Exit 1 |
|---|---|---|
| `ratchet --help` | help text printed | — |
| `ratchet run ...` | run completed and entries recorded (even if the tested command failed) | invalid arguments or a ledger/filesystem error |
| `ratchet report ledger` | no flaky test found | at least one flaky test found |
| `ratchet report --soft ledger` | always, so the summary can be inspected without failing CI | invalid arguments or a filesystem error |
| `ratchet quarantine ledger dir` | quarantine file written | invalid arguments or a filesystem error |

A consistently failing test is recorded and reported under `stable`/`failed`; `report` fails the gate only when a test both passes and fails under the configured variations. A missing test command is recorded as a failed `default` entry rather than crashing the run — inspect the JSON output or the ledger if the command may be misconfigured.

## Quarantine never hides a failure

Quarantine is advisory state, not suppression. `ratchet report` keeps listing every flaky test before and after `ratchet quarantine`; no result is deleted, relabelled, or given a fake pass. The quarantine file records `testId`, `reason`, bounded `evidence`, `createdAt`, an optional `maxRuns`, and a persisted `maxAgeDays`. `verifyQuarantine(dir, ledger)` classifies each quarantined id as `active`, `expired` (older than `maxAgeDays`, no longer flaky, or more distinct ledger runIds than `maxRuns`), or `unknown` (not present in the ledger). A missing or corrupt quarantine file fails safe: nothing is classified as active, so nothing can be treated as suppressed. Regenerate it with `ratchet quarantine` to restore a valid file.

## JavaScript API

Detect a flake and inspect its evidence (run this snippet from the project root):

```js
import { createRatchet, summarize, isFlaky } from 'ratchet';

const script = `
  console.log('ok 1 - stable');
  console.log((Number(process.env.RATCHET_SEED) % 2 ? 'not ok' : 'ok') + ' 2 - flips-with-seed');
`;

const { runId, entries } = await createRatchet({
  command: process.execPath,
  args: ['-e', script],
  runs: 4,
  seeds: [1, 2],
  clockOffsets: [0],
}).run();

const summary = summarize(entries);
console.log(runId.startsWith('ratchet-'));           // true
console.log(summary.flaky.map((item) => item.testId)); // [ 'flips-with-seed' ]
console.log(isFlaky(entries, 'flips-with-seed'));    // true
console.log(summary.flaky[0].seeds);                 // [ 1, 2 ]
```

Record a ledger, quarantine the flake, and verify the quarantine later:

```js
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAndRecord, readLedger, quarantine, verifyQuarantine } from 'ratchet';

const dir = mkdtempSync(join(tmpdir(), 'ratchet-example-'));
const ledgerPath = join(dir, 'ledger.jsonl');
const script = `
  console.log('ok 1 - stable');
  console.log((Number(process.env.RATCHET_SEED) % 2 ? 'not ok' : 'ok') + ' 2 - flips-with-seed');
`;

await runAndRecord({
  command: process.execPath,
  args: ['-e', script],
  runs: 4,
  seeds: [1, 2],
  clockOffsets: [0],
}, ledgerPath);

const ledger = readLedger(ledgerPath);
console.log(ledger.errors.length); // 0
const stateDir = join(dir, 'state');
const written = quarantine(ledgerPath, stateDir, { maxAgeDays: 14, maxRuns: 10 });
console.log(written.entries.map((entry) => entry.testId)); // [ 'flips-with-seed' ]
console.log(verifyQuarantine(stateDir, ledger)); // active: [ 'flips-with-seed' ]
```

`createRatchet` rejects an empty command, non-array `args`, empty `seeds`/`clockOffsets`, a non-object `env`, non-integer or non-positive `runs`, and non-positive, non-finite or non-numeric `timeout`. `appendResult` and `readLedger` bound evidence to 512 characters without splitting a Unicode surrogate pair. Injected `RATCHET_SEED`, `RATCHET_CLOCK_OFFSET` and `RATCHET_RUN` values are applied after caller-supplied `env`, so a caller cannot override them.

## Ledger format

One JSON object per line, in append order:

```json
{"runId":"ratchet-abc-1-1","testId":"flaky-case","ok":false,"seed":2,"clockOffset":0,"durationMs":12.5,"at":"2026-01-02T03:04:05.000Z","evidence":"expected 1, got 2"}
```

## Limits

- The TAP parser recognises anchored `ok N - name` / `not ok N - name` lines and directives such as `# SKIP` remain part of the name; indented subtests and YAML blocks are not parsed. A command with no TAP lines yields a single `default` result based on its exit code.
- Ratchet is not a sandbox and does not hide failures. See [SECURITY.md](SECURITY.md) for the threat model and [PERFORMANCE.md](PERFORMANCE.md) for benchmark data and tradeoffs.

## Development

```sh
npm test                 # node --test test/
node bench.mjs           # hot-path benchmark
```
