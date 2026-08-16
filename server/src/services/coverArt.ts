/**
 * Server-side twin of the client's cover-art generator.
 *
 * Social-preview scrapers need a fetchable URL, so link previews cannot use the
 * client's data URI. This renders the same gradient behind /api/cover/:seed,
 * which keeps the artwork identical in both places and keeps the request on
 * this machine instead of handing every shared song's id to picsum.photos.
 *
 * Kept deliberately in sync with services/coverArt.ts in the frontend — same
 * hash, same hues, same geometry.
 */

/** FNV-1a — matches the client implementation exactly. */
function hash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function coverArtSvg(seed: string, width = 1200, height = 630): string {
  const h = hash(seed);
  const hue  = h % 360;
  const hue2 = (hue + 40 + ((h >> 9) % 60)) % 360;
  const angle = (h >> 3) % 360;
  const cx = 20 + ((h >> 5) % 60);
  const cy = 20 + ((h >> 11) % 60);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">` +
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
    `</svg>`
  );
}
