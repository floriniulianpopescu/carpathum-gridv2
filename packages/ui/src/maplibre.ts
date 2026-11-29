/**
 * MapLibre setup shared by every map. MapLibre 6 ships its worker as a separate ES module that
 * bundlers do not emit on their own: let Vite bundle it (with the shared chunk it imports) and tell
 * MapLibre where it is. Import this module instead of "maplibre-gl" directly.
 */
import { setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);

export * from "maplibre-gl";

/** Read a design token at runtime (the map paints with real colours, not CSS variables). */
export const token = (name: string, fallback: string) => {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
};
