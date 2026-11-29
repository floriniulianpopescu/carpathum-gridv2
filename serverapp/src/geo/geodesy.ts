/** Spherical geodesy on WGS84 mean radius. Good to ~0.5 % at these distances (< 100 km). */
export const EARTH_R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export interface LonLat {
  lon: number;
  lat: number;
}

export function distanceM(a: LonLat, b: LonLat): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a → b, degrees clockwise from north, [0, 360). */
export function bearingDeg(a: LonLat, b: LonLat): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached from `a` after `distM` metres on initial bearing `brgDeg`. */
export function destination(a: LonLat, brgDeg: number, distM: number): LonLat {
  const d = distM / EARTH_R;
  const b = rad(brgDeg);
  const lat1 = rad(a.lat);
  const lon1 = rad(a.lon);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(b) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    );
  return { lon: ((deg(lon2) + 540) % 360) - 180, lat: deg(lat2) };
}

/** Great-circle interpolation between a and b, f in [0, 1]. */
export function interpolateGc(a: LonLat, b: LonLat, f: number): LonLat {
  const dist = distanceM(a, b);
  if (dist < 0.01) return { ...a };
  return destination(a, bearingDeg(a, b), dist * f);
}

/** Local east/north offset in metres of b relative to a (small distances). */
export function enuM(a: LonLat, b: LonLat): { e: number; n: number } {
  return {
    e: rad(b.lon - a.lon) * EARTH_R * Math.cos(rad((a.lat + b.lat) / 2)),
    n: rad(b.lat - a.lat) * EARTH_R,
  };
}
