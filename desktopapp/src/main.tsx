import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";
import { queryClient } from "./lib/api";
import { isSignedIn, resume, signOut, subscribe } from "./lib/auth";
import { AssessmentScreen } from "./screens/Assessment";
import { Login } from "./screens/Login";
import { Overview } from "./screens/Overview";
import { Search } from "./screens/Search";
import { Status } from "./screens/Status";
import { VesselScreen } from "./screens/Vessel";
import { Watchlists } from "./screens/Watchlists";

function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const up = () => setOn(true);
    const down = () => setOn(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return on;
}

function Shell() {
  const online = useOnline();
  const nav = "padding:4px 10px;border-radius:6px";
  const link = {
    style: Object.fromEntries(nav.split(";").map((d) => d.split(":"))) as React.CSSProperties,
    activeProps: { style: { background: "var(--cg-surface-2)", fontWeight: 600 } },
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <header
        style={{
          display: "flex",
          gap: 6,
          alignItems: "center",
          padding: "8px 14px",
          borderBottom: "1px solid var(--cg-border)",
          background: "var(--cg-surface)",
        }}
      >
        <b style={{ marginRight: 12 }}>Carpathum Grid</b>
        <Link to="/" {...link}>
          Vessels
        </Link>
        <Link to="/map" {...link}>
          Map
        </Link>
        <Link to="/watchlists" {...link}>
          Watchlists
        </Link>
        <Link to="/status" {...link}>
          Status
        </Link>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn"
          onClick={() => signOut(async () => queryClient.clear())}
        >
          Sign out
        </button>
      </header>
      {!online ? (
        <div className="banner offline">
          Offline · showing cached data; new assessments and reports are disabled.
        </div>
      ) : null}
      <main style={{ flex: 1, overflow: "auto", padding: 16 }}>
        <Outlet />
      </main>
    </div>
  );
}

const root = createRootRoute({ component: Shell });
const searchRoute = createRoute({ getParentRoute: () => root, path: "/", component: Search });
const watchlistsRoute = createRoute({
  getParentRoute: () => root,
  path: "/watchlists",
  component: Watchlists,
});
const mapRoute = createRoute({ getParentRoute: () => root, path: "/map", component: Overview });
const statusRoute = createRoute({ getParentRoute: () => root, path: "/status", component: Status });
const vesselRoute = createRoute({
  getParentRoute: () => root,
  path: "/vessels/$id",
  component: VesselPage,
});
const assessmentRoute = createRoute({
  getParentRoute: () => root,
  path: "/assessments/$id",
  component: AssessmentPage,
});
function VesselPage() {
  return <VesselScreen id={vesselRoute.useParams().id} />;
}
function AssessmentPage() {
  return <AssessmentScreen id={assessmentRoute.useParams().id} />;
}
const router = createRouter({
  routeTree: root.addChildren([
    searchRoute,
    mapRoute,
    watchlistsRoute,
    statusRoute,
    vesselRoute,
    assessmentRoute,
  ]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function App() {
  const signedIn = useSyncExternalStore(subscribe, isSignedIn);
  const [resumed, setResumed] = useState(false);
  useEffect(() => {
    resume().finally(() => setResumed(true));
  }, []);
  if (!resumed)
    return (
      <p className="cg-muted" style={{ padding: 16 }}>
        Starting…
      </p>
    );
  return signedIn ? <RouterProvider router={router} /> : <Login />;
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
