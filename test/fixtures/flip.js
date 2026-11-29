// Deterministic TAP fixture: the "flaky-case" test fails on odd seeds.
const seed = Number(process.env.RATCHET_SEED ?? '0');
const failing = Number.isFinite(seed) && seed % 2 === 1;

process.stdout.write('ok 1 - stable-case\n');
process.stdout.write(`${failing ? 'not ok' : 'ok'} 2 - flaky-case\n`);
process.exitCode = failing ? 1 : 0;
