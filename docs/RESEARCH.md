# Ratchet — competitive research

Research date: 2026-11-29. Method: live web searches plus direct fetches of npm registry JSON, vendor documentation, project READMEs, and a peer-reviewed review. Every URL cited below was actually fetched; 404 responses are reported as 404s.

## Comparison table

| Tool / source (fetched) | Detection method | Evidence recorded | Quarantine lifecycle | Seed / clock variation | Gap relative to Ratchet |
|---|---|---|---|---|---|
| [jest-retries](https://registry.npmjs.org/jest-retries/latest) / [README](https://github.com/bluzi/jest-retries) | Wraps a Jest test with a retry count; "Automatically retry flaky tests with Jest." | None beyond pass/fail after retries. | None. | None. | Hides failure by retrying; no ledger, no detection criterion, no quarantine record. |
| [`test-retry` on npm](https://registry.npmjs.org/test-retry/latest) | — | — | — | — | A placeholder whose `postinstall` prints "please use the private registry && exit 1"; not a usable OSS tool. |
| [Vitest `retry`](https://raw.githubusercontent.com/vitest-dev/vitest/main/docs/config/retry.md) (also in the [config reference](https://vitest.dev/config/#retry)) | Retries a failed test N times, with optional delay and error `condition` (RegExp/function). | Retry count only. | None. | None. | A retry mechanism inside one test runner; no cross-run ledger, no framework independence. |
| [Vitest `repeats`](https://raw.githubusercontent.com/vitest-dev/vitest/main/docs/config/repeats.md) | Repeats every test regardless of result; "useful for verifying that tests are stable across multiple runs." | Fails the test if any repetition fails. | None. | None (same environment each repetition). | Closest built-in to stability checking, but no varied causal factors, no per-run evidence ledger, no quarantine. |
| [Node TAP](https://registry.npmjs.org/tap/latest) / [docs](https://tapjs.github.io/tapjs/modules/tap.html) | TAP framework: tests are separate processes, machine-parseable TAP output, plugin architecture. | TAP output; docs describe reporters and machine-parseable stored output. | No quarantine feature documented in fetched pages. | None documented. | TAP is a data format Ratchet can consume optionally; it is not a detector/ledger. Registry check for [`@tapjs/retry`](https://registry.npmjs.org/@tapjs%2Fretry/latest) returned 404. |
| [flaky-test-detector](https://registry.npmjs.org/flaky-test-detector/latest) / [README](https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/README.md) / [package.json](https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/package.json) | Re-runs the given command (adaptive, up to 8 runs); Wilson interval + Bayesian flake probability; stdout scraping or JUnit XML; failure fingerprinting and root-cause heuristics. | Per-commit history JSON, dashboard, failure clusters. | Emits a quarantine manifest with owner and deadline; `--ci` fails only on HIGH-severity flakes. | Not mentioned in fetched README or package metadata. | Strongest OSS competitor found: local-first, zero deps, statistics, and a quarantine manifest. Still infers flakiness from whatever the environment happened to do, rather than deliberately varying seed/clock; its history is per-checkout and it does not document a run-count-based expiry verification step. |
| [flaky-test-scorer](https://github.com/JustasMonkev/flaky-test-scorer) | Deterministic scoring of existing JUnit XML / Playwright JSON / JSON / CSV / JSONL history; flipRate or entropy, EWMA weighting, gating score. | Append-only JSONL history with transitions, duration variance, failure clusters; corrupt lines counted and skipped with a warning. | Explicitly "Not in scope: quarantine/auto-modification of test files." | None. | Post-hoc ranking of artifacts, not active experimentation; corrupt lines are warned-and-skipped rather than surfaced as unreadable records; no quarantine verification. |
| [flakelens](https://github.com/Fahadullah-dev/flakelens) | Wilson confidence interval over JUnit XML/TAP history; Python library, pytest plugin, MCP server; `run_flakiness_scan(test_path, runs=20)` for suites with no history. | Per-run history in `.flakelens/history/` (JUnit round-trip); distinguishes flaky / broken / stable-pass / insufficient-data. | `suggest_quarantine(...)` produces a list. | None documented. | Language-specific (pytest-centric), history local unless cached in CI, no seed/clock variation, no machine-readable quarantine with verification. |
| [CircleCI Test Insights](https://circleci.com/docs/guides/insights/insights-tests) | Cloud test analytics; flaky = test failed **and** passed on the same commit in a 14-day window. | Dashboard over most recent 100 runs. | Vendor feature (not examined in the fetched page). | None. | SaaS; definition depends on organic CI reruns, not controlled variation; no local JSONL ledger. |
| [Trunk Flaky Tests — quarantining](https://docs.trunk.io/flaky-tests/quarantining) | Vendor detection classifies tests as Flaky vs Broken; quarantined failures keep running but have exit codes overridden. | Audit log of overrides, per-job quarantine dashboard, webhooks, API. | Manual or auto-quarantine, Always/Never overrides; audit events. | None documented. | Vendor backend and uploader required; no local ledger, no evidence of seed/clock variation, no documented run-count expiry check. |
| [Harness Test Analysis Plugin](https://developer.harness.io/continuous-integration/3.0/use-harness-ci/use-harness-ci/run-tests/flaky-tests) | Parses JUnit XML in a CI step; `fail_on_quarantine` decides whether the pipeline fails. | YAML quarantine list with `classname`, `name`, `start_date`, `end_date`, `meta`. | Date-range based (`start_date`/`end_date`); `meta` is ignored by plugin logic. | None. | Has date-window expiry but no per-attempt evidence, no run-count expiry, no expiring-verification workflow, and no local append-only ledger. |
| [Rasheed et al., multivocal review (arXiv)](https://arxiv.org/html/2212.00908v1) | Research basis: dynamic methods "manifest flakiness" by varying causal factors including random number seeds, event order, environment, and test ordering; Table 5 lists FLASH as "Rerun (Vary random number seeds)". Also classifies randomness seed and system time/timeouts as causes. | n/a | n/a | Yes, in research tools (Java/Python focus). | Validates Ratchet's *premise*; the review's tools are mostly Java, with only one JavaScript tool listed, and are not general JS CLI ledgers. |

## The exact differentiated claim

Ratchet's claim is the **combination** of three things not found together in the fetched sources: (1) it *actively perturbs* two named causes of nondeterminism — `RATCHET_SEED` and `RATCHET_CLOCK_OFFSET` — across otherwise identical runs of any command (framework-agnostic, exit codes plus optional TAP, no shell by default); (2) it calls a test flaky only when that test both passes and fails under those configured variations, and records the seed/offset evidence for each flip in an append-only local JSONL ledger where corrupt lines are reported rather than silently skipped; and (3) its quarantine is a machine-readable file that keeps flakes visible, records reasons, expires by **run count or date**, and can be explicitly verified later. Retry tools ([jest-retries](https://github.com/bluzi/jest-retries), [Vitest retry](https://raw.githubusercontent.com/vitest-dev/vitest/main/docs/config/retry.md)) hide or repeat failures; history scorers ([flaky-test-detector](https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/README.md), [flaky-test-scorer](https://github.com/JustasMonkev/flaky-test-scorer), [flakelens](https://github.com/Fahadullah-dev/flakelens)) infer flakiness from whatever happened; vendor quarantine systems ([Trunk](https://docs.trunk.io/flaky-tests/quarantining), [Harness](https://developer.harness.io/continuous-integration/3.0/use-harness-ci/use-harness-ci/run-tests/flaky-tests)) manage suppression but require a platform and do not document seed/clock perturbation. This is an absence-of-evidence claim limited to the sources checked, not a proof that no other tool does this.

## What remains unverified

- No competitor was installed or run. Statements about their internals come from READMEs, registry metadata, and vendor docs only.
- The `flaky-test-detector` README does not mention seed or clock variation, but its source (beyond the [file list in package.json](https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/package.json)) was not read; it could inject environment variables internally. Its npm `/latest` returned 0.1.0 while the repository `package.json` says 0.1.1 — version state is unclear.
- CircleCI's flaky-test *detection* page was fetched, but its quarantine feature page was not; no claim is made here about whether CircleCI supports quarantining.
- The NonDex paper PDF could not be fetched (unsupported content type by the fetch tool). The seed-variation premise rests on the [arXiv review](https://arxiv.org/html/2212.00908v1), not on NonDex's own documentation.
- TAP coverage was partial: the fetched docs describe the framework and plugin system, but no dedicated flaky/quarantine plugin was identified; [`@tapjs/retry`](https://registry.npmjs.org/@tapjs%2Fretry/latest) returned 404. Other plugins may exist.
- No third-party test suite was run through Ratchet. Whether arbitrary commands actually honour `RATCHET_SEED` and `RATCHET_CLOCK_OFFSET` depends on the suite under test and is unverified.
- Detection quality (false positives/negatives) was not compared empirically with any competitor.
- [PLAN.md](../PLAN.md) asserts that cross-engine flakiness (Chromium vs WebKit) is a documented 2026 problem; that specific claim was not verified in this research.
- Vendor capabilities (Trunk, Harness, CircleCI) were taken from public docs; no hands-on verification of expiry or audit behaviour was performed.

## Sources fetched

- https://registry.npmjs.org/jest-retries/latest
- https://github.com/bluzi/jest-retries
- https://registry.npmjs.org/test-retry/latest
- https://registry.npmjs.org/tap/latest
- https://tapjs.github.io/tapjs/modules/tap.html
- https://registry.npmjs.org/@tapjs%2Fretry/latest
- https://vitest.dev/guide/features.html
- https://vitest.dev/config/#retry
- https://api.github.com/repos/vitest-dev/vitest/contents/docs/config
- https://raw.githubusercontent.com/vitest-dev/vitest/main/docs/config/retry.md
- https://raw.githubusercontent.com/vitest-dev/vitest/main/docs/config/repeats.md
- https://registry.npmjs.org/flaky-test-detector/latest
- https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/README.md
- https://raw.githubusercontent.com/samuel-martin363/flaky-test-detector/main/package.json
- https://github.com/JustasMonkev/flaky-test-scorer
- https://github.com/Fahadullah-dev/flakelens
- https://circleci.com/docs/guides/insights/insights-tests
- https://docs.trunk.io/flaky-tests/quarantining
- https://developer.harness.io/continuous-integration/3.0/use-harness-ci/use-harness-ci/run-tests/flaky-tests
- https://arxiv.org/html/2212.00908v1
