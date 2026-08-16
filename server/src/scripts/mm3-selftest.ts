/** Self-test: prove the UI's params map onto a valid engine invocation. */
import { buildArgs, buildCaption, normaliseLyrics, ENGINE_DEFAULTS } from '../services/minimax.js';

const p = {
  lyrics: '[verse] Neon rain on empty streets\n[chorus] Hold the line',
  style: 'dark synthwave', bpm: 110, keyScale: 'A minor',
  duration: 20, inferenceSteps: 15, instrumental: false,
};
console.log('--- CAPTION (first 380 chars) ---\n' + buildCaption(p as any).slice(0, 380));
console.log('\n--- LYRICS normalised ---\n' + JSON.stringify(normaliseLyrics(p.lyrics, false)));
console.log('\n--- INSTRUMENTAL lyrics ---\n' + JSON.stringify(normaliseLyrics(p.lyrics, true)));
console.log('\n--- ENGINE ENV ---\n' + JSON.stringify(ENGINE_DEFAULTS));
const args = buildArgs(p as any, '/tmp/mm3ui/out.wav');
console.log('\n--- ARGS ---\n' + args.map(a => (a.length > 70 ? a.slice(0, 70) + '…' : a)).join(' '));
