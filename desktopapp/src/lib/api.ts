import { createApiClient } from "@carpathum/api-client";
import { QueryClient } from "@tanstack/react-query";
import { getAccessToken, refresh } from "./auth";
import { getApiBase } from "./config";

export const api = () =>
  createApiClient({ baseUrl: getApiBase(), getToken: getAccessToken, refresh });

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      retry: (n, err) => n < 2 && !(err as { status?: number }).status?.toString().startsWith("4"),
    },
    // Writes are never retried or queued: a billable action must not fire unexpectedly later (spec §4).
    mutations: { retry: false },
  },
});
