# Ratchet — Security Review

## Scope

Reviewed for version 0.1.0 (`package.json`): `src/index.js`, `src/runner.js`, `src/ledger.js`, `src/quarantine.js`, `src/cli.js`, and `PLAN.md`. ESM only, Node >= 20, zero runtime dependencies. Not reviewed: tests, README.

The library re-runs a configured command with varied `RATCHET_SEED`/`RATCHET_CLOCK_OFFSET` values, parses exit codes and TAP-like lines, appends JSONL results to a ledger, summarizes flakiness with evidence, writes a `ratchet.quarantine.json` file, and exposes `ratchet run|report|quarantine` CLI commands.

## Threat model

**Trusted:** the command being run, its arguments, `cwd`, `env`, and the caller's ledger/quarantine paths. These are supplied by CI configuration or the CLI user.

**Untrusted:** output from the test command (stdout/stderr, TAP-like lines, evidence text), ledger JSONL content (corrupt or crafted lines), quarantine-file content, and hostile objects passed to `normalise()`/`summarize()`/`isFlaky()`.

**Attacker goals considered:** leak parent environment secrets into test output or ledger; cause unbounded subprocess runs or hangs; write/overwrite files outside the workspace via ledger/quarantine paths; forge quarantine records so real failures are ignored; inject misleading or control-character evidence into reports.

**What this library does NOT protect against:**

- It is **not a sandbox**. `spawnSync` launches an arbitrary configured command with the process's privileges and a near-complete copy of the parent environment (`runner.js:66-78`). The test command can read files, use network, and spawn children; the timeout bounds the direct child only.
- `shell: false` (`runner.js:77`) prevents shell metacharacter interpretation, but it does **not** make an arbitrary command safe — the caller chooses the executable and arguments.
- Quarantine state is plain local JSON with no signature or integrity check (`quarantine.js:17-29,56-58`). Anyone who can write the directory can forge, alter, or expire records.
- Flakiness detection is evidence-based (passes and fails under identical configured variations, `ledger.js:95-105`), not proof of determinism. Evidence is truncated and unauthenticated.
- The config hash (`runner.js:9-17`, FNV-1a) is a non-cryptographic identifier, not an integrity check.

## Findings

| ID | Severity | Location | Risk | Mitigation status |
|---|---|---|---|---|
| RT-01 | High | `src/runner.js:66-78` (env at 70-76); CLI command selection at `src/cli.js:38-42` | The spawned command inherits all of `process.env` and runs with the user's privileges; third-party or flaky test scripts can exfiltrate CI secrets. No sandbox, no clean-environment option. | **Partial** — `shell: false` and an argument array (66-78); injected `RATCHET_*` variables are applied last (73-75). No isolation. |
| RT-02 | Medium | `src/runner.js:28-56,65-83` | `runs` (default 10) still has no upper bound, so a large value means that many sequential spawns. `timeout` (default 10000) was previously unvalidated and `timeout: 0` disabled the deadline in Node's `spawnSync`; the library now rejects non-positive, non-finite and non-numeric timeouts. | **Partial** — library rejects non-integer/non-positive `runs` (43-46) and bad `timeout` (52-54); default timeout 10 s passed to `spawnSync` (72); CLI also checks `--runs` (`cli.js:46-49`). No upper bound on either value. |
| RT-03 | Medium | `src/ledger.js:28-32`; `src/quarantine.js:31-59`; paths from `src/cli.js:43,60,68-70` | `ledgerPath` and quarantine `dir` are used directly in `mkdirSync(..., {recursive:true})` + `appendFileSync`/`writeFileSync` with no containment check. A caller-supplied path (including `..` or an absolute path) can create or overwrite files anywhere the process user can write. | **Unmitigated** |
| RT-04 | Medium | `src/quarantine.js:18-30,84-115` | The quarantine file is unauthenticated local JSON. `readQuarantine()` silently resets to defaults on parse failure (21-29), and `maxAgeDays` is taken from the file with only a `Number.isFinite` check (25). A forged file can quarantine arbitrary known tests, mark them active, or make entries never expire; a future `createdAt` yields a negative age. | **Partial** — entry shape checks (58,99) and `knownIds`/`flakyIds`/run-count verification (87-107); a missing or corrupt file fails safe in `verifyQuarantine` (no entry is active); no integrity protection. |
| RT-05 | Medium | `src/runner.js:99-103,106-117`; `src/ledger.js:24,39`; `src/cli.js:53,63` | The first non-TAP stdout/stderr line (or spawn error message) is captured as evidence, persisted to the ledger, and printed by the CLI. It may contain secrets from test output; ledgers are commonly committed to repositories. `readFileSync` loads the whole ledger with no size cap. | **Partial** — `EVIDENCE_LIMIT = 512` at `runner.js:6,103` and `ledger.js:4,24`. |
| RT-06 | Low | `src/ledger.js:6-26,42-57`; `src/ledger.js:70,124` | `normalise()` coerces `evidence` with `String()` (24) without a guard; `summarize()` and `isFlaky()` coerce `entry.testId` with `String()` (70,124). A hostile object with a throwing `toString` can throw. In contrast, per-line parsing in `readLedger()` is guarded (52-56) and reports the line number without echoing raw content (49,55). | **Partial** — line-level `try/catch` exists for `readLedger`; `summarize`/`isFlaky` do not. |
| RT-07 | Low | `src/cli.js:12-25,82-84` | CLI error messages, including filesystem paths from failed reads, are emitted as JSON on stderr/stdout with no redaction. | **Unmitigated** |
| RT-08 | Informational | `src/runner.js:9-17`; `PLAN.md:19` | Config hashing uses FNV-1a (non-cryptographic) for run IDs only; quarantined tests are always reported rather than hidden (documented design). Not security controls. | **N/A** — by design. |

## Mitigations actually present in the code

- **No shell execution:** `spawnSync(command, args, { shell: false, ... })` with an argument array (`runner.js:66-78`), so shell metacharacters in arguments are not interpreted.
- **Deterministic injection:** `RATCHET_SEED`, `RATCHET_CLOCK_OFFSET`, and `RATCHET_RUN` are applied after the caller's `env` (`runner.js:73-75`), so they cannot be overridden by caller-supplied values.
- **Positive, finite timeout:** 10 000 ms in config (`runner.js:36`) passed to `spawnSync` (72). `createRatchet()` rejects `0`, negatives, `NaN`, infinities and non-numbers (`runner.js:52-54`), so `timeout: 0` can no longer disable the deadline (RT-02). A caller may still choose an arbitrarily large positive timeout.
- **Bounded evidence:** a 512-code-unit cap is applied both when capturing (`runner.js:102-106`, via `capEvidence`) and when normalizing ledger entries (`ledger.js:6-10,25`); `capEvidence` drops a trailing high surrogate so evidence never ends in half of a Unicode pair.
- **TAP-ish parsing:** only lines matching the anchored `TAP_LINE` regex are treated as test results (`runner.js:5,85-93`); otherwise a single default result from the exit status is used (95-97).
- **Corrupt-ledger reporting:** `readLedger()` catches JSON parse and normalize failures per line, recording `{line, message}` instead of skipping lines silently (`ledger.js:42-57`).
- **Quarantine checks:** entries require a non-null `testId` (`quarantine.js:40,75`); `verifyQuarantine()` cross-checks known IDs and current flakiness before marking an entry active (64-83), and applies an age limit from `maxAgeDays` (5,41,79).
- **CLI structure:** `run` requires the `--` separator before the test command (`cli.js:38-40`); `--runs` must be a positive integer (46-49); errors are caught at top level and reported with exit code 1 (78-85).

## Residual risks

RT-01 is the dominant residual risk: the configured test command runs with the caller's privileges and inherits the parent environment, with no sandbox. RT-02 means the run count and timeout are caller-controlled (both must be positive and the timeout must be finite, but neither has an upper bound). RT-03 allows ledger/quarantine paths outside the workspace, and RT-04 means quarantine records can be forged or never expire (a corrupt file fails safe in `verifyQuarantine`: no entry is classified as active). RT-05 persists potentially sensitive test output into ledgers despite the 512-character cap. Do not run untrusted commands, scrub secrets from the environment, keep ledgers in trusted locations, and treat quarantine files as advisory state rather than an enforcement boundary.

## Reporting

Please report suspected vulnerabilities privately through this repository's private security-advisory / vulnerability-reporting facility, or via the maintainer contact published with the repository. Do not open a public issue for an exploitable bug. Include the affected version, a minimal reproduction (command/config, ledger or quarantine JSON), Node version, and the impact you observed.
