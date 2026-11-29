/**
 * Copernicus Data Space Ecosystem helpers (source src_s1_cdse, free and open).
 * Uses the OAuth client (client_credentials) that works for the Sentinel Hub APIs
 * (Process API). OData product downloads need a user token and are not used (decision
 * 2026-11-29: Process API, AOI at 10 m).
 */
import { required } from "../lib/env";

const TOKEN_URL =
  "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token";
export const STAC_URL = "https://stac.dataspace.copernicus.eu/v1";
export const PROCESS_URL = "https://sh.dataspace.copernicus.eu/api/v1/process";

let cached: { token: string; expiresAt: number } | null = null;

/** Bearer token for the Sentinel Hub APIs; refreshed 60 s before expiry. Never logged. */
export async function cdseToken(): Promise<string> {
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.token;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: required("CDSE_CLIENT_ID"),
    client_secret: required("CDSE_CLIENT_SECRET"),
  });
  const res = await fetch(TOKEN_URL, { method: "POST", body });
  if (!res.ok) throw new Error(`CDSE token request failed: HTTP ${res.status}`);
  const j = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: j.access_token, expiresAt: Date.now() + j.expires_in * 1000 };
  return cached.token;
}

/** Sigma0 (linear, ellipsoid) VV + VH + dataMask as FLOAT32. Versioned: part of the manifest. */
export const EVALSCRIPT_S1_SIGMA0 = `//VERSION=3
// carpathum s1-sigma0 v1
function setup() {
  return { input: ["VV", "VH", "dataMask"], output: { bands: 3, sampleType: "FLOAT32" } };
}
function evaluatePixel(s) { return [s.VV, s.VH, s.dataMask]; }`;

export interface Tile {
  row: number;
  col: number;
  bbox: [number, number, number, number];
  width: number;
  height: number;
}

/**
 * Split an AOI into Process API tiles of at most `maxPx` per side at ~`resM` metres.
 * Pixel size in degrees is derived at the AOI's mid latitude.
 */
export function tileAoi(
  aoi: [number, number, number, number],
  resM = 10,
  maxPx = 2500,
  tileDeg: { lon: number; lat: number } = { lon: 0.25, lat: 0.15 },
): Tile[] {
  const [minLon, minLat, maxLon, maxLat] = aoi;
  const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
  const mPerDegLat = 111_132;
  const mPerDegLon = 111_320 * Math.cos(midLat);
  const tiles: Tile[] = [];
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  for (let r = 0, lat = minLat; lat < maxLat - 1e-9; r++, lat += tileDeg.lat) {
    for (let c = 0, lon = minLon; lon < maxLon - 1e-9; c++, lon += tileDeg.lon) {
      const b: [number, number, number, number] = [
        round(lon),
        round(lat),
        round(Math.min(lon + tileDeg.lon, maxLon)),
        round(Math.min(lat + tileDeg.lat, maxLat)),
      ];
      const width = Math.round(((b[2] - b[0]) * mPerDegLon) / resM);
      const height = Math.round(((b[3] - b[1]) * mPerDegLat) / resM);
      if (width > maxPx || height > maxPx)
        throw new Error(`tile ${r},${c} is ${width}x${height} px, above ${maxPx}`);
      tiles.push({ row: r, col: c, bbox: b, width, height });
    }
  }
  return tiles;
}

/**
 * Process API time filter for exactly one slice.
 * Sentinel Hub matches slices by sensing start at millisecond precision, while STAC gives
 * microseconds: [start, end) would EXCLUDE this slice (…57.578 < …57.578974) and INCLUDE
 * the next one (…22.577 < …22.577591). Shifting 1 s earlier keeps this slice only.
 * (Found 2026-11-29: the unshifted window returned 73 empty tiles out of 81.)
 */
export function processTimeWindow(startIso: string, endIso: string): { from: string; to: string } {
  const shift = (iso: string) => new Date(new Date(iso).getTime() - 1000).toISOString();
  return { from: shift(startIso), to: shift(endIso) };
}

export function processRequest(tile: Tile, from: string, to: string): string {
  return JSON.stringify({
    input: {
      bounds: {
        bbox: tile.bbox,
        properties: { crs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84" },
      },
      data: [
        {
          type: "sentinel-1-grd",
          dataFilter: {
            timeRange: { from, to },
            acquisitionMode: "IW",
            polarization: "DV",
            resolution: "HIGH",
          },
          processing: {
            backCoeff: "SIGMA0_ELLIPSOID",
            orthorectify: true,
            demInstance: "COPERNICUS_30",
          },
        },
      ],
    },
    output: {
      width: tile.width,
      height: tile.height,
      responses: [{ identifier: "default", format: { type: "image/tiff" } }],
    },
    evalscript: EVALSCRIPT_S1_SIGMA0,
  });
}
