import type { Position } from './types';

/**
 * WGS84 UTM → longitude/latitude, by the Krüger series (Karney 2011) to fourth
 * order: accurate to well under a millimetre anywhere inside a zone.
 */

export interface UtmZone {
  /** 1–60. */
  zone: number;
  south: boolean;
}

const A = 6378137; // semi-major axis (m)
const F = 1 / 298.257223563; // flattening
const E2 = F * (2 - F); // first eccentricity squared
const E = Math.sqrt(E2);
const K0 = 0.9996; // scale on the central meridian
const N = F / (2 - F); // third flattening
const RECTIFYING_RADIUS = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const BETA = [
  N / 2 - (2 / 3) * N ** 2 + (37 / 96) * N ** 3 - N ** 4 / 360,
  N ** 2 / 48 + N ** 3 / 15 - (437 / 1440) * N ** 4,
  (17 / 480) * N ** 3 - (37 / 840) * N ** 4,
  (4397 / 161280) * N ** 4,
];

/** Why an easting/northing can't be a UTM coordinate, or null if it can. */
export function utmRangeError(easting: number, northing: number): string | null {
  if (!(easting >= 100_000 && easting <= 900_000)) {
    return `easting ${easting} is outside 100000–900000 m`;
  }
  if (!(northing >= 0 && northing <= 10_000_000)) {
    return `northing ${northing} is outside 0–10000000 m`;
  }
  return null;
}

export function utmToLonLat({ zone, south }: UtmZone, easting: number, northing: number): Position {
  const xi = (northing - (south ? 10_000_000 : 0)) / (K0 * RECTIFYING_RADIUS);
  const eta = (easting - 500_000) / (K0 * RECTIFYING_RADIUS);
  let xiP = xi;
  let etaP = eta;
  BETA.forEach((b, i) => {
    const k = 2 * (i + 1);
    xiP -= b * Math.sin(k * xi) * Math.cosh(k * eta);
    etaP -= b * Math.cos(k * xi) * Math.sinh(k * eta);
  });

  // Conformal latitude back to geodetic latitude, by Newton's method on tan φ.
  const tauP = Math.sin(xiP) / Math.hypot(Math.sinh(etaP), Math.cos(xiP));
  let tau = tauP / (1 - E2);
  for (let i = 0; i < 5; i++) {
    const sec = Math.hypot(1, tau);
    const sigma = Math.sinh(E * Math.atanh((E * tau) / sec));
    const tauI = tau * Math.hypot(1, sigma) - sigma * sec;
    tau +=
      ((tauP - tauI) / Math.hypot(1, tauI)) *
      ((1 + (1 - E2) * tau * tau) / ((1 - E2) * sec));
  }

  const deg = 180 / Math.PI;
  const lon = zone * 6 - 183 + Math.atan2(Math.sinh(etaP), Math.cos(xiP)) * deg;
  // Zones 1 and 60 can spill over the antimeridian.
  return [lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon, Math.atan(tau) * deg];
}
