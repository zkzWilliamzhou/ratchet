# Ratchet — PLAN

## One-line description
A flaky-test detector and quarantine ledger: re-run a test command with varied seeds and clock offsets, identify nondeterministic cases from evidence, and quarantine them without hiding them.

## Why
Cross-engine flakiness (Chromium vs WebKit) is a documented 2026 problem. CI vendors offer quarantining, but there is no small, OSS, framework-agnostic ledger that records *why* a test was flaky and verifies it later.

## Goals / acceptance criteria
- `createRatchet({ command, args, runs, seeds, clockOffsets, cwd, env })`: executes the command via `node:child_process.spawnSync` (no shell by default), injecting `RATCHET_SEED` and `RATCHET_CLOCK_OFFSET`.
- `appendResult(ledgerPath, result)`, `readLedger(ledgerPath)`, `summarize(ledger)`, `isFlaky(ledger, testId)`: deterministic, JSONL-based; corrupt lines are reported, never silently skipped.
- A case is flaky only when it both passes and fails under identical configured variations; summary includes seed/offset evidence for each flip.
- `quarantine(ledgerPath, dir)` writes a machine-readable `ratchet.quarantine.json` with reasons; `verifyQuarantine(dir, ledger)` detects expired quarantines (by run count or date).
- CLI: `ratchet run -- <command> ...`, `ratchet report <ledger>`, `ratchet quarantine <ledger> <dir>`.
- Tests use local fixture scripts that flip deterministically; `node --test test/` passes; zero runtime deps.

## Non-goals
- Not a test runner, not a retry mechanism that hides failures (a quarantined test is always reported).
- Does not parse frameworks' native reporters; it works from exit codes and optional TAP lines.

## Workflow
research → development → testing → security → performance → 8 review rounds → architecture change only after behavior is proven unchanged.
