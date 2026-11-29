# Ratchet Glossary
- **Run** — One execution of the configured test command with a specific seed and clock offset.
- **Result** — One observed pass or fail for a test id within a Run, with evidence.
- **Ledger** — The append-only JSONL record of Results.
- **Flake** — A test id with both a pass and a fail across otherwise identical variations.
- **Quarantine** — A machine-readable record that keeps a Flake visible while excluding it from a gate.
- **Evidence** — The bounded stdout/stderr fragment that explains a Result.
