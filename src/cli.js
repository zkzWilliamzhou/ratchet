#!/usr/bin/env node
import { readLedger, summarize } from './ledger.js';
import { runAndRecord } from './runner.js';
import { quarantine } from './quarantine.js';

const USAGE = `Usage:
  ratchet run --ledger <path> [--runs <n>] -- <command> [args...]
  ratchet report [--soft] <ledger>
  ratchet quarantine <ledger> <dir>
  ratchet --help`;

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`);
    const eq = arg.indexOf('=');
    const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).replaceAll('-', '');
    const value = eq === -1 ? args[i + 1] : arg.slice(eq + 1);
    if (value === undefined) throw new Error(`missing value for ${arg}`);
    flags[name] = value;
    if (eq === -1) i += 1;
  }
  return flags;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const command = argv[0];
  const rest = argv.slice(1);

  if (command === 'run') {
    const separator = rest.indexOf('--');
    if (separator === -1) throw new Error('run requires -- before the test command');
    const flags = parseFlags(rest.slice(0, separator));
    const testCommand = rest[separator + 1];
    const testArgs = rest.slice(separator + 2);
    if (!flags.ledger) throw new Error('run requires --ledger <path>');
    if (!testCommand) throw new Error('run requires a command after --');
    let runs;
    if (flags.runs !== undefined) {
      runs = Number(flags.runs);
      if (!Number.isInteger(runs) || runs < 1) throw new TypeError('--runs must be a positive integer');
    }
    const options = { command: testCommand, args: testArgs };
    if (runs !== undefined) options.runs = runs;
    const result = await runAndRecord(options, flags.ledger);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }

  if (command === 'report') {
    const soft = rest.includes('--soft');
    const ledgerPath = rest.find((arg) => arg !== '--soft');
    if (!ledgerPath) throw new Error('report requires a ledger path');
    const { entries, errors } = readLedger(ledgerPath);
    const summary = summarize(entries);
    process.stdout.write(`${JSON.stringify({ ...summary, errors })}\n`);
    return !soft && summary.flaky.length > 0 ? 1 : 0;
  }

  if (command === 'quarantine') {
    const [ledgerPath, dir] = rest;
    if (!ledgerPath || !dir) throw new Error('quarantine requires <ledger> <dir>');
    const written = quarantine(ledgerPath, dir);
    process.stdout.write(`${JSON.stringify(written)}\n`);
    return 0;
  }

  throw new Error(`unknown command: ${command}`);
}

main()
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((error) => {
    process.stderr.write(`${JSON.stringify({ error: error?.message ?? String(error) })}\n`);
    process.exitCode = 1;
  });
