import { runMinimax } from '../services/minimax.js';
import { config } from '../config/index.js';

const P = { lyrics: '[verse]\ntest', style: 'trap', duration: 20 } as any;

async function shows(label: string, bin: string, out: string, args?: string[]) {
  (config as any).minimax.bin = bin;
  if (args) (config as any).__testArgs = args;
  try { await runMinimax(P, out); console.log(`${label}: NO ERROR (unexpected)\n`); }
  catch (e) { console.log(`${label}:\n    ${(e as Error).message}\n`); }
}

async function main() {
  await shows('1. missing binary', '/nonexistent/audiocpp_cli', '/tmp/mm3fail/out.wav');
  await shows('2. engine exits nonzero', '/bin/false', '/tmp/mm3fail/out.wav');
  // exits 0 but writes nothing
  await shows('3. success with no audio', '/bin/true', '/tmp/mm3fail/out.wav');
  // A realistic engine failure: a diagnostic on stderr, then a nonzero exit.
  const sh = '/tmp/mm3fail/fake-engine.sh';
  (await import('fs')).writeFileSync(sh,
    '#!/bin/sh\necho "loading language_model_q4_0.gguf"\n' +
    'echo "error: failed to load model: file not found" >&2\nexit 1\n', { mode: 0o755 });
  await shows('4. engine error with diagnostic', sh, '/tmp/mm3fail/out.wav');
}
main();
