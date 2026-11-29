// Emits a controllable amount of non-TAP text to stdout or stderr to exercise
// evidence collection and its 512-character cap.
const length = Number(process.env.NOISE_LEN ?? '2000');
const text = `${'X'.repeat(Math.max(0, Number.isFinite(length) ? length : 0))}\n`;
const stream = process.env.NOISE_STREAM === 'stderr' ? process.stderr : process.stdout;
stream.write(text);
