/**
 * Deterministic local cover art.
 *
 * Songs without artwork used to fall back to `picsum.photos/seed/<song id>`,
 * which meant every track in the library announced its id to a third-party
 * server on each render, and the whole grid went blank on a machine with no
 * internet. Both are wrong for something whose point is that it runs on your
 * own hardware.
 *
 * This derives a gradient from the id instead: same id, same artwork, no
 * request. Returned as a data URI so it drops straight into an existing
 * `<img src>` with no other changes.
 */

/** FNV-1a — small, stable, and good enough to scatter ids across the hue wheel. */
function hash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function coverArt(seed: string | number | undefined | null, size = 400): string {
  const key = String(seed ?? 'untitled');
  const h = hash(key);

  // Two related hues rather than two random ones, so the pair always reads as
  // deliberate instead of accidental.
  const hue  = h % 360;
  const hue2 = (hue + 40 + ((h >> 9) % 60)) % 360;
  const angle = (h >> 3) % 360;
  const cx = 20 + ((h >> 5) % 60);
  const cy = 20 + ((h >> 11) % 60);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">` +
    `<defs>` +
    `<linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)">` +
    `<stop offset="0%" stop-color="hsl(${hue} 70% 55%)"/>` +
    `<stop offset="100%" stop-color="hsl(${hue2} 65% 32%)"/>` +
    `</linearGradient>` +
    `<radialGradient id="s">` +
    `<stop offset="0%" stop-color="hsl(${hue2} 90% 70%)" stop-opacity=".55"/>` +
    `<stop offset="100%" stop-color="hsl(${hue2} 90% 70%)" stop-opacity="0"/>` +
    `</radialGradient>` +
    `</defs>` +
    `<rect width="100" height="100" fill="url(#g)"/>` +
    `<circle cx="${cx}" cy="${cy}" r="45" fill="url(#s)"/>` +
    `</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
