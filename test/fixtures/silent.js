// Produces no output; exit status flips on RATCHET_SEED to exercise the
// synthetic `default` entry that the runner creates when no TAP is found.
const seed = Number(process.env.RATCHET_SEED ?? '0');
process.exitCode = Number.isFinite(seed) && seed % 2 === 1 ? 1 : 0;
