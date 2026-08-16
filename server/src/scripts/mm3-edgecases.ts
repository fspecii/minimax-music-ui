/**
 * What the engine actually receives for hostile or nonsensical input.
 * Every row must land inside LIMITS — the engine is never handed a value it
 * cannot use, no matter what the client sent.
 */
import { buildArgs, LIMITS } from '../services/minimax.js';

const CASES: Array<[string, any]> = [
  ['UI defaults (nothing set)', { lyrics: '[verse]\nhi', style: 'trap' }],
  ['legacy ACE-Step values',    { lyrics: '[verse]\nhi', style: 'trap', duration: 20, guidanceScale: 9.0, inferenceSteps: 12, arGuidanceScale: 2.2, topK: 0 }],
  ['duration 0',                { lyrics: '[verse]\nhi', style: 'trap', duration: 0 }],
  ['duration 99999',            { lyrics: '[verse]\nhi', style: 'trap', duration: 99999 }],
  ['negative steps',            { lyrics: '[verse]\nhi', style: 'trap', duration: 20, inferenceSteps: -5 }],
  ['string guidance',           { lyrics: '[verse]\nhi', style: 'trap', duration: 20, guidanceScale: 'abc' as any }],
  ['NaN / Infinity',            { lyrics: '[verse]\nhi', style: 'trap', duration: NaN, guidanceScale: Infinity, topK: -Infinity }],
  ['null-ish',                  { lyrics: '[verse]\nhi', style: 'trap', duration: null as any, topK: null as any }],
  ['fractional top-k',          { lyrics: '[verse]\nhi', style: 'trap', duration: 20, topK: 50.7 }],
  ['instrumental',              { style: 'lofi piano', lyrics: '', instrumental: true, duration: 20 }],
];

const KEY: Record<string, keyof typeof LIMITS> = {
  duration_sec: 'duration', num_inference_steps: 'steps',
  guidance_scale: 'guidance', ar_guidance_scale: 'arGuidance', top_k: 'topK',
};

let bad = 0;
for (const [label, p] of CASES) {
  const args = buildArgs(p, '/tmp/out.wav');
  const opts: Record<string, number> = {};
  args.forEach((a, i) => {
    if (a === '--request-option') {
      const [k, v] = args[i + 1].split('=');
      if (KEY[k]) opts[k] = Number(v);
    }
  });
  const shown = Object.entries(opts).map(([k, v]) => `${k}=${v}`).join(' ');
  const viol = Object.entries(opts).filter(([k, v]) => {
    const L = LIMITS[KEY[k]];
    return !Number.isFinite(v) || v < L.min || v > L.max;
  });
  if (viol.length) bad++;
  console.log(`${viol.length ? 'FAIL' : ' ok '}  ${label.padEnd(26)} ${shown}`);
}
console.log(bad === 0
  ? '\nAll inputs produced engine arguments inside the supported ranges.'
  : `\n${bad} case(s) escaped the limits.`);
process.exit(bad === 0 ? 0 : 1);
