/** How the runtime estimate compares to what was actually measured. */
import { estimateRuntimeSeconds } from '../services/acestep.js';

const measured: Array<[number, number, string]> = [
  [20, 60, '12.2s delivered'],
  [120, 256, '102s delivered'],
];

console.log('requested   estimate   actual   error');
for (const [req, actual, note] of measured) {
  const est = estimateRuntimeSeconds(req);
  const sign = est >= actual ? 'over' : 'UNDER';
  console.log(`   ${String(req).padStart(4)}s     ${String(est).padStart(4)}s    ${String(actual).padStart(4)}s   ${sign} by ${Math.abs(est - actual)}s  (${note})`);
}
console.log('\nprojected for other lengths:');
for (const d of [30, 60, 180, 360]) {
  console.log(`   ${String(d).padStart(4)}s     ${String(estimateRuntimeSeconds(d)).padStart(4)}s`);
}
console.log(`\n   (old behaviour: a flat 180s for every request)`);

// acestep.ts installs cleanup timers on import; nothing else to wait for.
process.exit(0);
