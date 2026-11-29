import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { appendResult, capEvidence } from './ledger.js';

const TAP_LINE = /^(not )?ok\s+(\d+)\s*-?\s*(.*)$/;
let instanceCounter = 0;

function hashConfig(config) {
  const text = JSON.stringify(config);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function firstMeaningfulLine(text) {
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() !== '') return line.trim();
  }
  return '';
}

export function createRatchet(options = {}) {
  const config = options ?? {};
  const {
    command,
    args = [],
    runs = 10,
    seeds = [1, 2, 3],
    clockOffsets = [0],
    cwd = process.cwd(),
    env = {},
    timeout = 10000,
  } = config;

  if (typeof command !== 'string' || command.trim() === '') {
    throw new TypeError('command must be a non-empty string');
  }
  if (!Array.isArray(args)) throw new TypeError('args must be an array');
  if (!Number.isInteger(runs) || runs < 1) {
    throw new TypeError('runs must be a positive integer');
  }
  if (!Array.isArray(seeds) || seeds.length === 0) {
    throw new TypeError('seeds must be a non-empty array');
  }
  if (!Array.isArray(clockOffsets) || clockOffsets.length === 0) {
    throw new TypeError('clockOffsets must be a non-empty array');
  }
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('env must be an object');
  }
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new TypeError('timeout must be a positive finite number');
  }

  const instanceId = ++instanceCounter;
  const configHash = hashConfig({ command, args, runs, seeds, clockOffsets, cwd, env });
  let runCounter = 0;

  return {
    async run() {
      const runId = `ratchet-${configHash}-${instanceId}-${++runCounter}`;
      const entries = [];

      for (let i = 0; i < runs; i += 1) {
        const seed = seeds[i % seeds.length];
        const clockOffset = clockOffsets[i % clockOffsets.length];
        const start = performance.now();
        const result = spawnSync(command, args, {
          cwd,
          encoding: 'utf8',
          timeout,
          env: {
            ...process.env,
            ...env,
            RATCHET_SEED: String(seed),
            RATCHET_CLOCK_OFFSET: String(clockOffset),
            RATCHET_RUN: String(i),
          },
          shell: false,
        });
        const durationMs = Math.round((performance.now() - start) * 100) / 100;
        const stdout = result.stdout ?? '';
        const stderr = result.stderr ?? '';
        const tests = [];
        let firstNonTap = '';

        for (const line of stdout.split(/\r?\n/)) {
          const match = TAP_LINE.exec(line);
          if (match) {
            const name = match[3].trim();
            tests.push({ testId: name || match[2], ok: !match[1] });
          } else if (firstNonTap === '' && line.trim() !== '') {
            firstNonTap = line.trim();
          }
        }

        if (tests.length === 0) {
          tests.push({ testId: 'default', ok: result.status === 0 });
        }

        const evidence = capEvidence(
          firstNonTap
          || firstMeaningfulLine(stderr)
          || (result.error ? result.error.message : ''),
        );
        const at = new Date().toISOString();

        for (const test of tests) {
          entries.push({
            runId,
            testId: test.testId,
            ok: test.ok,
            seed,
            clockOffset,
            evidence,
            durationMs,
            at,
          });
        }
      }

      return { runId, entries };
    },
  };
}

export async function runAndRecord(options, ledgerPath) {
  const { runId, entries } = await createRatchet(options).run();
  for (const entry of entries) appendResult(ledgerPath, entry);
  return { runId, entries };
}
