// Encodes injected environment values into TAP test ids so tests can assert
// exactly what the runner passed to the child process.
const pick = (name) => process.env[name] ?? '';

process.stdout.write(`ok 1 - seed-${pick('RATCHET_SEED')}\n`);
process.stdout.write(`ok 2 - offset-${pick('RATCHET_CLOCK_OFFSET')}\n`);
process.stdout.write(`ok 3 - run-${pick('RATCHET_RUN')}\n`);
process.stdout.write(`ok 4 - custom-${pick('RATCHET_CUSTOM')}\n`);
