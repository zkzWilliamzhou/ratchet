# Ratchet — Performance

## Command run

```
cd projects/ratchet && node bench.mjs
```

Node `v26.12.0`, ESM, zero runtime dependencies. The benchmark writes a 1,000-entry JSONL ledger in an OS temp directory (cleaned up afterwards), then measures 1,000 single-line appends, 200 full reads of the completed ledger, and 1,000 summaries of the parsed entries. No source files were modified for this task.

## Measured output (observed)

```
ratchet bench — node v26.12.0 — 1000-entry ledger
appendResult(1 line)   iterations=  1000 total=36.51ms mean/ms=0.036508 ops/sec=27391
readLedger(1000)       iterations=   200 total=102.70ms mean/ms=0.513494 ops/sec=1947
summarize(1000)        iterations=  1000 total=35.65ms mean/ms=0.035651 ops/sec=28050
```

Total wall time for the benchmark was about 0.18 s. An earlier run measured 37.58 ms for appends, 100.33 ms for reads and 39.24 ms for summaries; the ordering is unchanged.

## Hot path

`readLedger()` is the hotspot at 0.513 ms per 1,000 entries (1,947 ops/sec), about 14× slower per operation than a single append. The path is `src/ledger.js:34-60`: `readFileSync` of the whole file, `split('\n')` into ~1,000 strings, one `JSON.parse` per line (lines 42-50), then `normalise()` per entry (lines 52-56) which allocates a fresh object and re-slices evidence at lines 16-25. This is inherent to a JSONL ledger that must report corrupt lines instead of skipping them (`PLAN.md:11`), but the double pass — parse once into a raw object, then rebuild a normalised copy — is avoidable.

`appendResult()` at 36.5 µs/line (`src/ledger.js:28-32`) pays `mkdirSync` plus an open/write/close cycle per entry; `runAndRecord()` (`src/runner.js:125-129`) calls it once per test entry, so a real run multiplies this cost. `summarize()` at 35.7 µs (`src/ledger.js:62-112`) is close behind; `pushUnique()` at lines 114-117 uses `list.includes()`, an O(n) scan for every seed and clock offset.

## Optimization (recommended, not applied)

- Batch writes: add an `appendResults(ledgerPath, entries)` helper that performs one `mkdirSync` and one `appendFileSync` with all JSON lines joined by `\n`, and call it from `runAndRecord()` (`src/runner.js:125-129`) instead of looping `appendResult()` per entry (`src/ledger.js:28-32`). This reduces 1,000 open/close cycles to one.
- In `summarize()` (`src/ledger.js:73,86-87,114-117`), keep unique seeds and clock offsets in `Set`s during accumulation and convert to arrays at the end, preserving insertion order so the emitted JSON stays deterministic.
- Avoid the double allocation in `readLedger()` (`src/ledger.js:42-56`) by having `normalise()` optionally validate in place and return the parsed object when every field already has the canonical shape.

## Tradeoff

Batching trades crash durability for throughput: today, each line is fsynced to the append-only file individually, so a process killed mid-run leaves every previously appended result on disk. One batched write means a kill loses the whole batch, which weakens the ledger's value as evidence for why a test was quarantined. `Set`-based dedup preserves order but changes intermediate state shape and adds a conversion step; it only matters once a test sees many distinct seeds/offsets, which the 1,000-entry fixture does not (three seeds, three offsets). Validating in place would let caller-owned objects escape from `readLedger()`, breaking the guarantee that entries are normalised copies with bounded evidence (`src/ledger.js:4,24`). No source changes were made for the original performance task.

## Independent review update (2026-11-29)

Later review rounds added positive `runs`/`timeout` validation and surrogate-safe evidence capping to `src/runner.js` and `src/ledger.js`. `node bench.mjs` was re-run under Node v26.12.0 after those changes:

```
ratchet bench — node v26.12.0 — 1000-entry ledger
appendResult(1 line)   iterations=  1000 total=30.58ms mean/ms=0.030578 ops/sec=32703
readLedger(1000)       iterations=   200 total=97.60ms mean/ms=0.487995 ops/sec=2049
summarize(1000)        iterations=  1000 total=37.40ms mean/ms=0.037401 ops/sec=26737
```

A second baseline measured 29.73 ms / 99.68 ms / 38.47 ms; the ordering is unchanged. The recommended `Set`-based dedup in `summarize()` was then actually implemented and measured: 29.54/96.31/44.18 ms and 29.18/94.39/44.81 ms on two runs. `npm test` stayed green (39/39) and the 1,000-entry summary JSON was byte-for-byte identical to the baseline, but `summarize(1000)` was about 6 ms **slower** across 1,000 iterations with the fixture's five seeds and three offsets, so the optimization was reverted. A final run after reverting measured 28.68/96.58/37.14 ms with identical summary output and 39/39 tests passing. No batch-write or in-place-validation optimization was applied: the durability and normalisation tradeoffs above still stand.
