# Ratchet — Independent Review Log

Eight sequential review rounds performed against `PLAN.md`, the source in `src/`, the tests in `test/`, and the project's own `SECURITY.md` / `PERFORMANCE.md`. The log records commands actually run, observations actually made, real defects found (or an explicit "no new defect"), fixes applied, and the `npm test` result after each round. Nothing is recorded as observed unless a command produced it.

Baseline environment: Node `v26.12.0`, npm `11.20.0`, no `README.md` present, no git repository in the project directory.

Baseline command: `cd projects/ratchet && npm test 2>&1; echo "EXIT=$?"; node --version; npm --version`
Baseline observation: 33 tests, 33 pass, 0 fail, `EXIT=0`; Node v26.12.0, npm 11.20.0.

## Round 1 — Functional defects vs `PLAN.md` (incl. recent quarantine + timeout fixes)

**Focus.** Check every acceptance criterion in `PLAN.md`, then specifically exercise the recent fixes: persisted `maxAgeDays`, explicit overrides, `maxRuns` counted from real ledger `runId`s, and positive-timeout validation. Also probe unvalidated configuration values.

**Commands run (exact).**
- `cd projects/ratchet && npm test 2>&1; echo "EXIT=$?"; node --version; npm --version` (baseline, above).
- Wrote `/private/var/folders/62/.../opencode/ratchet-review/round1.mjs` (heredoc) and ran `cd projects/ratchet && node /private/var/folders/62/.../opencode/ratchet-review/round1.mjs`.
- `cd projects/ratchet && node --input-type=module -e 'import {createRatchet} from "./src/index.js"; for (const runs of [0, 2.5, -1]) { ... }'`
- `cd projects/ratchet && npm test 2>&1 | tail -12` (before fix), and again after fix.

**Observed.**
- Timeout validation works: `0`, `-1`, `NaN`, `Infinity`, `'1000'`, `null` each threw `TypeError: timeout must be a positive finite number`; `timeout: 1` was accepted.
- Persisted `maxAgeDays`: a quarantine file containing `maxAgeDays: 30` and a 10-day-old entry was regenerated with `maxAgeDays: 30` and the same `createdAt`; `verifyQuarantine` then returned `{"expired":[],"active":["flaky"],"unknown":[]}`.
- Explicit override: `quarantine(ledger, dir, {maxAgeDays: 5})` wrote `maxAgeDays: 5` and reset the now-expired `createdAt`.
- `maxRuns`: with 3 *distinct* runIds (and extra duplicate lines sharing those runIds), `maxRuns: 2` produced `expired: ["flaky"]` while `maxRuns: 5` produced `active: ["flaky"]`. Duplicate lines did not inflate the count, confirming real runIds are counted.
- Core ledger behaviour matched the plan: no corrupt lines, `total: 3`, `flaky: ["flaky"]`, `isFlaky === true`, 3 distinct runIds.
- Unvalidated `runs` was a real defect: `runs=2.5` produced **3** entries (`for (i=0; i<2.5; i++)` runs three times), and `runs=-1` silently produced **0** entries. CLI validated `--runs`, but the library API did not.

**Real defect found.** Yes — `createRatchet()` accepted non-integer and non-positive `runs`, silently spawning more times than configured (2.5 → 3 runs) or doing nothing (-1 → 0 runs). This is the library-level analogue of the existing timeout validation fix.

**Fix applied.** `src/runner.js`: added `if (!Number.isInteger(runs) || runs < 1) throw new TypeError('runs must be a positive integer');` immediately after the `args` check. `test/runner.test.js`: extended the existing validation test with `runs` values `0, -1, 2.5, '3', Infinity`.

**Result of re-running `npm test`.** 33 tests, 33 pass, 0 fail, `EXIT=0`. Re-probe: `runs=0|-1|2.5` now each throw `TypeError: runs must be a positive integer`; `runs=2` still produces exactly 2 entries.

## Round 2 — Edge cases

**Focus.** Real `node:test` coverage for non-positive timeout, huge ledgers, weird TAP lines, corrupt quarantine JSON, and unicode test ids.

**Commands run (exact).**
- Wrote `/private/var/folders/62/.../opencode/ratchet-review/round2.mjs` (heredoc) and ran `cd projects/ratchet && node /private/var/folders/62/.../opencode/ratchet-review/round2.mjs` (before and after the fix).
- `cd projects/ratchet && npm test 2>&1 | tail -30`.
- `cd projects/ratchet && node /private/var/folders/62/.../round2.mjs 2>&1 | grep -E 'UNICODE|WEIRD_TAP|HUGE'` (after fix).

**Observed (before fix).**
- Weird TAP probe: `ok 1 - alpha`, `not ok 2 - beta # TODO later`, `ok 3 - skipme # SKIP not today`, `ok 4`, `1..3`, indented `ok 5`, `Bail out!`, and a unicode id all processed without crashing. Recognised six entries; `1..3` became the evidence string; the indented subtest was not recognised (simple anchored TAP parser, consistent with `PLAN.md:19`); the unicode id `café ✓ 日本語 🚀` was correctly detected as flaky.
- Huge ledger: 5,000 lines, 0 errors, 5,000 entries, ~3 ms read and ~1 ms summarize, 7 flaky ids, 708,345 bytes on disk; `quarantine()` + `verifyQuarantine()` yielded 7 active entries, 0 expired.
- Corrupt quarantine JSON (`{ not json`, empty file, `null`, `{"entries":{}}`, invalid entry/maxAgeDays shapes): every variant returned `{active:[], expired:[], unknown:[]}`. This fails safe — nothing is treated as quarantined or suppressed — so no defect.
- Unicode ids round-tripped exactly through ledger, summary, `isFlaky`, quarantine and verify.
- **Real defect:** evidence ending at the 512th UTF-16 code unit split the emoji `🚀`: stored evidence ended with lone high surrogate `d83d` and the raw JSONL contained `\ud83d` (`UNICODE ... "evidenceLength":512,"lastCodeUnit":"d83d","rawHasSurrogateEscape":true`).
- Timeout ad-hoc probe still threw for `0`, `-5`, `NaN`.

**Real defect found.** Yes — `String(...).slice(0, 512)` in both `runner.js` (capture) and `ledger.js` (`normalise`) could cut a surrogate pair in half, persisting malformed evidence.

**Fix applied.** `src/ledger.js`: added exported internal `capEvidence(value)` that caps at 512 code units and drops a trailing high surrogate; `normalise()` now uses it. `src/runner.js`: imports `capEvidence` from `ledger.js` and uses it for captured evidence (removed the duplicate `EVIDENCE_LIMIT` constant). Tests added: dedicated non-positive/non-finite timeout test (`test/runner.test.js`), weird-TAP/unicode-id run test (`test/runner.test.js`), surrogate-safe truncation and 2,000-line ledger tests (`test/ledger.test.js`), and corrupt-quarantine fail-safe test (`test/quarantine.test.js`).

**Result of re-running `npm test`.** 38 tests, 38 pass, 0 fail, `EXIT=0`. Re-probe after fix: `UNICODE ... "evidenceLength":511,"lastCodeUnit":"78","rawHasSurrogateEscape":false`; huge-ledger and weird-TAP observations unchanged.

## Round 3 — Compatibility

**Focus.** ESM import shape, `package.json` `exports`/`bin`, Node 20 syntax, no non-builtin APIs, `shell: false` in practice.

**Commands run (exact).**
- `cd projects/ratchet && node --input-type=module -e 'import * as m from "ratchet"; console.log(Object.keys(m).sort().join(","))'`
- `cd projects/ratchet && grep -rhoE "from '(node:)?[a-z_/]+'" src test bench.mjs | sort -u`
- `cd projects/ratchet && grep -n 'spawnSync\|shell:' src/runner.js`
- `cd projects/ratchet && for f in src/*.js test/*.js test/fixtures/*.js bench.mjs; do node --check "$f" || exit 1; done`
- `cd projects/ratchet && npm pack --dry-run 2>&1 | tail -25`
- Packed with `npm pack --pack-destination <tmp>/consumer`, then in that directory `npm init -y && npm install ./ratchet-0.1.0.tgz && node --input-type=module -e 'import {...} from "ratchet"; ...' && ./node_modules/.bin/ratchet --help | head -4`.
- Wrote/ran `round3.mjs` (heredoc) through `node /private/var/folders/62/.../round3.mjs`.
- Attempted `timeout 90 npx -y -p node@20 node --version`; this produced no output within 120 s and was moved to the background (network-restricted environment). No Node 20 runtime result was obtained.
- `cd projects/ratchet && npm test 2>&1 | tail -8`.

**Observed.**
- Self-reference ESM import `from "ratchet"` resolved to exactly the 8 intended exports: `appendResult,createRatchet,isFlaky,quarantine,readLedger,runAndRecord,summarize,verifyQuarantine`.
- All imports are Node built-ins: `node:assert/strict`, `node:child_process`, `node:fs`, `node:os`, `node:path`, `node:perf_hooks`, `node:test`, `node:url`. No runtime dependencies; `package.json` has no `dependencies`.
- `spawnSync(command, args, { ..., shell: false })` at `src/runner.js:71,82`; `src/cli.js` has a `#!/usr/bin/env node` shebang and mode `-rwxr-xr-x`; the installed `./node_modules/.bin/ratchet --help` printed the usage block.
- `npm pack --dry-run` listed 7 files (LICENSE, package.json, 5 src files); README.md is in `files` but does not exist yet (to be created in Round 4).
- `node --check` passed on every source, test, fixture and bench file. Syntax used (`??`, optional chaining, `replaceAll`, `Array.prototype.at`, `node:test`) is available in Node 20; **runtime execution under Node 20 itself was not verified** because the `npx node@20` download produced no output in this environment.
- Shell probe: an argument containing `; touch <marker>; $(touch <marker>)` was passed literally as the test id and no marker file was created (`markerCreated:false, literalArgPreserved:true`).

**Real defect found.** No new defect.

**Fix applied.** None (compatibility checks passed; Node 20 runtime verification remains an open item).

**Result of re-running `npm test`.** 38 tests, 38 pass, 0 fail, `EXIT=0`.

### Node 20 follow-up (background command completed after this round)

`timeout 90 npx -y -p node@20 node --version` ended with `npm error process terminated`, `signal SIGTERM`; the Node 20 package could not be downloaded in this environment. Node 20 runtime execution remains **unverified**; static syntax compatibility was checked with `node --check` under Node 26.

## Round 4 — Usability

**Focus.** CLI diagnostics and exit codes; create the missing `README.md`; make quarantine semantics explicit (a quarantined test is reported, never hidden).

**Commands run (exact).**
- Wrote/ran `round4.sh` and `round4b.sh` (heredocs) via `cd projects/ratchet && bash /private/var/folders/62/.../round4.sh` and `... round4b.sh`.
- `cd projects/ratchet && npm test 2>&1 | tail -8 && wc -l README.md`.

**Observed.**
- `ratchet report <flaky-ledger>` printed the full flaky entry and exited **1**; `ratchet quarantine <ledger> <state>` wrote the file and exited **0**; a second `ratchet report` printed the identical flaky entry and still exited **1** — quarantine did not hide it. `verifyQuarantine` reported `{"expired":[],"active":["flaky"],"unknown":[]}`; `report --soft` printed the same summary with exit **0**.
- A bad ledger path produced `{"error":"ENOTDIR: not a directory, mkdir '...'"}` on stderr with exit **1**.
- `ratchet run` with a missing binary exited **0** and recorded a `default` failed entry with evidence `spawnSync ... ENOENT`; `ratchet run` with a failing test exited **0** and recorded `{"testId":"broken","ok":false}`; a following `report` showed `stable: ["broken"]` and exited **0**. These behaviours are codified by existing tests, so they were documented rather than changed.
- No `README.md` existed; created a 119-line one with CLI usage, an exit-code table, quarantine-never-hides semantics, two runnable JavaScript API examples, ledger format, limits, and development commands.

**Real defect found.** No new defect (observed CLI exit-code behaviour matches the existing test contract; the missing README was the gap and is now filled).

**Fix applied.** Created `README.md`.

**Result of re-running `npm test`.** 38 tests, 38 pass, 0 fail, `EXIT=0`; `README.md` is 119 lines.

## Round 5 — Security

**Focus.** Re-read `SECURITY.md`, then verify its claims and the four required controls: no shell interpolation, bounded evidence, timeouts always positive, and no arbitrary environment override of the injected `RATCHET_*` values.

**Commands run (exact).**
- `Read SECURITY.md lines 25-55` (findings, mitigations, residual risks) and the earlier full-file read.
- `cd projects/ratchet && node --input-type=module -e 'import {createRatchet} from "./src/index.js"; const {entries}=await createRatchet({command:process.execPath,args:[process.cwd()+"/test/fixtures/env-echo.js"],runs:1,seeds:[42],clockOffsets:[7],env:{RATCHET_SEED:"evil",RATCHET_CLOCK_OFFSET:"evil",RATCHET_RUN:"evil"}}).run(); console.log(JSON.stringify(entries.map(e=>[e.testId,e.seed,e.clockOffset])))'`
- Round 3 shell probe and Round 2 evidence probe (re-used as evidence for these controls).
- `cd projects/ratchet && npm test 2>&1 | tail -8 && echo "--- stale timeout claims remaining ---" && grep -n 'timeout: 0\|timeout.*not validated\|only checks' SECURITY.md || true`.

**Observed.**
- Shell interpolation: none (Round 3 marker probe: `markerCreated:false`, literal argument preserved; `shell: false` at `runner.js:82`).
- Bounded evidence: 512 code units, now surrogate-safe (Round 2 probe).
- Timeouts: `0`, negatives, `NaN`, infinities, non-numbers all rejected; default 10 s is positive (Round 1 probe).
- Env override probe with caller-supplied `RATCHET_SEED: 'evil'`, `RATCHET_CLOCK_OFFSET: 'evil'`, `RATCHET_RUN: 'evil'` produced `[["seed-42",42,7],["offset-7",42,7],["run-0",42,7],["custom-",42,7]]` — the injected values always won.
- **Real documentation defect:** `SECURITY.md` still described the pre-fix state: RT-02 said `runs` had no library validation and `timeout` was not validated / `timeout: 0` disabled the deadline; the mitigations list repeated the `timeout: 0` bypass; residual risks repeated it. RT-04 and RT-05 line references had also drifted after the fixes.

**Real defect found.** Yes — stale, now-false security claims in `SECURITY.md` (the code was fixed, the review document was not).

**Fix applied.** Updated `SECURITY.md`: RT-02 now records the positive-integer `runs` and positive-finite `timeout` validation while retaining the no-upper-bound residual risk; the mitigations list says the timeout is always positive/finite and that evidence capping is surrogate-safe; RT-04 now notes `verifyQuarantine` fails safe on a corrupt file; residual risks no longer claim `timeout: 0` removes the deadline. Added a real `node:test` regression test in `test/runner.test.js` proving caller `env` cannot override `RATCHET_SEED`, `RATCHET_CLOCK_OFFSET` or `RATCHET_RUN`.

**Result of re-running `npm test`.** 39 tests, 39 pass, 0 fail, `EXIT=0`. The grep confirmed that remaining `timeout: 0` mentions are accurate historical statements ("previously unvalidated", "can no longer disable the deadline"), not current vulnerabilities.

## Round 6 — Performance

**Focus.** Re-read `PERFORMANCE.md`, run `bench.mjs`, and only optimize if the suite stays green and summary output is unchanged.

**Commands run (exact).**
- `Read PERFORMANCE.md` (full file).
- `cd projects/ratchet && node bench.mjs` (baseline, twice).
- Wrote/ran `summary-snapshot.mjs` (heredoc) via `cd projects/ratchet && node /private/var/folders/62/.../summary-snapshot.mjs > .../before-summary.txt`, then `after-summary.txt` and `reverted-summary.txt`.
- `diff <(head -1 .../before-summary.txt) <(head -1 .../after-summary.txt)` and the same against `reverted-summary.txt`.
- `cd projects/ratchet && npm test 2>&1 | tail -8` after the optimization and again after reverting.
- `cd projects/ratchet && node bench.mjs` after the optimization (twice) and after reverting (once).

**Observed.**
- Baseline (two runs): append 30.58 / 29.73 ms, read 97.60 / 99.68 ms, summarize 37.40 / 38.47 ms for the documented iteration counts.
- The Set-based dedup recommended in `PERFORMANCE.md:31` was implemented (`Set`s during accumulation, arrays in emitted JSON). `npm test` stayed at 39/39 and the snapshot diff printed `SUMMARY_IDENTICAL` — the 1,000-entry summary JSON was byte-for-byte unchanged.
- Optimized benchmark: summarize 44.18 / 44.81 ms — about 6 ms slower over 1,000 iterations. No benefit on the documented fixture (five seeds, three offsets).
- Reverted the change; post-revert snapshot again printed `SUMMARY_IDENTICAL_AFTER_REVERT`, `npm test` 39/39, and the final benchmark measured 28.68 / 96.58 / 37.14 ms — back in the baseline range.
- Appended a "Independent review update (2026-11-29)" section to `PERFORMANCE.md` recording the measured runs and the attempted/reverted optimization.

**Real defect found.** No new defect (performance regression was introduced by our own experiment and removed before the round ended; no pre-existing defect observed).

**Fix applied.** No source change retained. `PERFORMANCE.md` updated with the observed measurements and the optimization outcome.

**Result of re-running `npm test`.** After the experiment: 39 tests, 39 pass, 0 fail, `EXIT=0`. After reverting: 39 tests, 39 pass, 0 fail, `EXIT=0`.

## Round 7 — Documentation truth

**Focus.** Verify every JavaScript code block in `README.md` by actually running it, then fix any failures.

**Commands run (exact).**
- Wrote/ran `round7.mjs` (heredoc): `cd projects/ratchet && node /private/var/folders/62/.../round7.mjs`. It regex-extracted all ```` ```js ```` blocks, wrote each to a temporary `.readme-snippet-N.mjs` in the project root (so `import ... from 'ratchet'` self-reference resolves), ran it with `spawnSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8' })`, printed status/stdout/stderr, and deleted the snippets in `finally`.
- `cd projects/ratchet && ls -a | grep -E '^\\.readme-snippet' || echo "no snippet leftovers"` and `npm test 2>&1 | tail -8`.

**Observed.**
- Exactly 2 JavaScript blocks found. Block 1 exited **0** with empty stderr and stdout `"true\n[ 'flips-with-seed' ]\ntrue\n[ 1, 2 ]\n"` — matching every inline expectation in the README. Block 2 exited **0** with empty stderr and stdout `"0\n[ 'flips-with-seed' ]\n{ expired: [], active: [ 'flips-with-seed' ], unknown: [] }\n"` — also matching its inline expectations.
- No temporary snippet files left behind.

**Real defect found.** No new defect — both JS blocks were truthful as written.

**Fix applied.** None.

**Result of re-running `npm test`.** 39 tests, 39 pass, 0 fail, `EXIT=0`.

## Round 8 — Final regression

**Focus.** `npm test`, `npm pack --dry-run`, README smoke, and confirmation that behaviour is unchanged after all fixes.

**Commands run (exact).**
- `cd projects/ratchet && npm test 2>&1 | tail -12`
- `cd projects/ratchet && npm pack --dry-run 2>&1 | tail -20`
- `cd projects/ratchet && node /private/var/folders/62/.../round7.mjs` (README JS smoke; same extractor as Round 7).
- `cd projects/ratchet && node /private/var/folders/62/.../summary-snapshot.mjs > .../final-summary.txt` and `diff <(head -1 .../before-summary.txt) <(head -1 .../final-summary.txt)`.
- Fresh pack into `<tmp>/final-consumer`, `npm init -y`, `npm install ./ratchet-0.1.0.tgz`, then `./node_modules/.bin/ratchet --help`, `run --ledger ledger.jsonl --runs 2 -- node -e '...'`, `report ledger.jsonl`, `quarantine ledger.jsonl state`, `report ledger.jsonl` again with `diff report.out report2.out`, and `node --input-type=module -e 'import {readLedger,verifyQuarantine} from "ratchet"; ...'`.

**Observed.**
- 39/39 tests pass. `npm pack --dry-run` now lists **8** files, including `README.md` (5.9 kB); package size 7.9 kB, unpacked 23.1 kB.
- README JS smoke again found 2 blocks, both exit 0 with the exact same stdout as Round 7.
- The 1,000-entry summary snapshot was byte-for-byte identical to the Round 6 pre-optimization baseline (`SUMMARY_UNCHANGED`).
- Installed-package smoke: `--help` printed usage; `run` exited 0 and wrote 4 entries with a flaky id; `report` printed the flaky entry and exited **1**; `quarantine` exited 0; `report` after quarantine printed byte-identical output and still exited **1** (`REPORT_IDENTICAL`) — the quarantined test was never hidden; `verifyQuarantine` returned `{"expired":[],"active":["flips-with-seed"],"unknown":[]}`.

**Real defect found.** No new defect.

**Fix applied.** None (final verification only).

**Result of re-running `npm test`.** 39 tests, 39 pass, 0 fail, `EXIT=0`.

## Final report

**Real defects found and fixed.**
1. Round 1 — `createRatchet()` accepted non-integer/non-positive `runs` (`runs: 2.5` spawned 3 times, `runs: -1` spawned 0 times). Added positive-integer validation in `src/runner.js` plus test assertions.
2. Round 2 — evidence truncation split a UTF-16 surrogate pair, persisting a lone high surrogate (`\ud83d`). Added surrogate-safe `capEvidence()` in `src/ledger.js`, used by both normalise and runner capture, plus regression tests.
3. Round 5 — `SECURITY.md` still claimed `timeout: 0` disables the deadline and `runs` had no library validation; updated the document to match the fixed code and added a test that caller `env` cannot override injected `RATCHET_*` values.
4. Round 4 gap (not a code defect) — `README.md` was missing; created with CLI semantics, exit codes, quarantine-never-hides explanation, and two runnable API examples.
5. Round 6 — a Set-based `summarize()` optimization was experimentally applied, benchmarked as slower, and reverted; `PERFORMANCE.md` records the measurements.

**Final test counts.** `npm test`: 39 tests, 39 pass, 0 fail, 0 skipped, 0 todo (baseline was 33/33). New tests: timeout validation, env-override protection, weird TAP/unicode ids, surrogate-safe capping, 2,000-line ledger, corrupt-quarantine fail-safe; plus added assertions for `runs` validation.

**Unverified items.**
- Node 20 runtime execution: `npx -y -p node@20 node --version` failed with `SIGTERM` (no network/package available). Only static `node --check` under Node v26.12.0 and source-level API compatibility were verified.
- No third-party test suite was run through Ratchet; whether arbitrary suites honour the injected `RATCHET_SEED`/`RATCHET_CLOCK_OFFSET` remains caller-dependent (also noted in `docs/RESEARCH.md`).
- Competitor comparisons in `docs/RESEARCH.md` were not independently re-fetched in this review.
- Known residual security risks remain by design (documented in `SECURITY.md`): no sandbox, unbounded `runs`/timeout upper limit, unvalidated ledger/quarantine paths, unauthenticated quarantine JSON, hostile `toString()` in `summarize`/`isFlaky`, unredacted CLI error strings.
