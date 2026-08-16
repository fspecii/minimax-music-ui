/** End-to-end: drive the real engine through the adapter and verify audio. */
import { runMinimax } from '../services/minimax.js';
import { statSync } from 'fs';

const out = '/tmp/mm3ui/e2e.wav';
const job = { stage: undefined as string | undefined, progress: undefined as number | undefined, logs: [] as string[] };
const t0 = Date.now();
await runMinimax(
  { lyrics: '[verse] Neon rain on empty streets\n[chorus] Hold the line tonight',
    style: 'dark synthwave', bpm: 110, keyScale: 'A minor', duration: 20, inferenceSteps: 15 },
  out,
  { onLine: (l) => { job.logs.push(l); if (/metrics\./.test(l)) console.log('  ' + l); } },
);
const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nOK — engine finished in ${secs}s, wrote ${(statSync(out).size / 1e6).toFixed(1)} MB`);
