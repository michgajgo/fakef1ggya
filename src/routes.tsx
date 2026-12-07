import type { RouteObject } from "react-router";
import App from "./App";
import Admin from "./pages/Admin";
import Home from "./pages/Home";
import { lazy, Suspense } from "react";

const Race = lazy(() => import("./pages/Race"));
const Controller = lazy(() => import("./pages/Controller"));
const Source = lazy(() => import("./pages/Source"));
const Credits = lazy(() => import("./pages/Credits"));
const SilverstonePreview = lazy(() => import("./pages/SilverstonePreview"));

// Every page of the app is listed here, and only here. main.tsx builds the router from this
// array and exposes it as window.__baze.routes so the BAZE preview can list the pages.
// App (src/App.tsx) is the shell around every page; it renders the current page in <Outlet />.
// A page only the owner opens carries handle: { owner: true }: the preview's page list groups it
// apart from the visitor pages. The owner layer is in src/owner/ (src/owner/OWNER.md).
export const routes: RouteObject[] = [
  {
    element: <App />,
    children: [
      { path: "/admin", element: <Admin />, handle: { owner: true } },
      { index: true, element: <Home /> },
      { path: "/race/:id", element: <Suspense fallback={<div className="fixed inset-0 bg-[#0d0f14]" />}><Race /></Suspense> },
      { path: "/controller", element: <Suspense fallback={<div className="fixed inset-0 bg-[#0d0f14]" />}><Controller /></Suspense> },
      { path: "/source", element: <Suspense fallback={<div className="fixed inset-0 bg-[#101218]" />}><Source /></Suspense> },
      { path: "/credits", element: <Suspense fallback={<div className="fixed inset-0 bg-black" />}><Credits /></Suspense> },
      { path: "/silverstone-preview", element: <Suspense fallback={<div>Loading Silverstone…</div>}><SilverstonePreview /></Suspense> },
      { path: "*", element: <Home /> },
    ],
  },
];
