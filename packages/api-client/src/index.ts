/**
 * Typed API client generated from serverapp/openapi.yaml (via @carpathum/api-types + openapi-fetch).
 * The client never holds secrets: it asks the app for a bearer token and, on 401, lets the app
 * refresh once (rotating refresh token) before giving up.
 */
import type { paths, Schemas } from "@carpathum/api-types";
import createClient, { type Middleware } from "openapi-fetch";

export type { Schemas };
export type Assessment = Schemas["Assessment"];
export type AssessmentSummary = Schemas["AssessmentSummary"];
export type Vessel = Schemas["Vessel"];
export type VesselSummary = Schemas["VesselSummary"];
export type EvidenceItem = Schemas["EvidenceItem"];
export type Report = Schemas["Report"];
export type Watchlist = Schemas["Watchlist"];
export type ServiceStatus = Schemas["ServiceStatus"];
export type Problem = Schemas["Problem"];

export interface ClientOptions {
  baseUrl: string;
  /** Current access token, or null when signed out. */
  getToken: () => string | null;
  /** Called on 401: refresh and return a new token, or null to give up (sign out). */
  refresh?: () => Promise<string | null>;
  fetch?: typeof fetch;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Partial<Problem> | null,
  ) {
    super(problem?.detail ?? problem?.title ?? `HTTP ${status}`);
    this.name = "ApiError";
  }
}

export function createApiClient(o: ClientOptions) {
  const base = o.fetch ?? globalThis.fetch;
  // Retry once with a refreshed token on 401 (the request body is cloned before the first attempt).
  const authFetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const retry = req.clone();
    const send = (r: Request, token: string | null) => {
      if (token) r.headers.set("Authorization", `Bearer ${token}`);
      return base(r);
    };
    const res = await send(req, o.getToken());
    if (res.status !== 401 || !o.refresh) return res;
    const fresh = await o.refresh();
    return fresh ? send(retry, fresh) : res;
  };
  const client = createClient<paths>({ baseUrl: o.baseUrl, fetch: authFetch });
  const throwOnError: Middleware = {
    async onResponse({ response }) {
      if (response.ok || response.status === 304) return response;
      const problem = (await response
        .clone()
        .json()
        .catch(() => null)) as Partial<Problem> | null;
      throw new ApiError(response.status, problem);
    },
  };
  client.use(throwOnError);
  /** Binary GETs (report PDF, evidence crops) with the same auth handling. */
  const blob = async (path: string, accept?: string): Promise<Blob> => {
    const res = await authFetch(`${o.baseUrl}${path}`, {
      headers: accept ? { Accept: accept } : {},
    });
    if (!res.ok)
      throw new ApiError(
        res.status,
        (await res.json().catch(() => null)) as Partial<Problem> | null,
      );
    return res.blob();
  };
  return { ...client, blob, baseUrl: o.baseUrl };
}

export type ApiClient = ReturnType<typeof createApiClient>;
