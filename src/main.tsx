import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { routes } from "./routes";
import { startMusic } from "./game/audio";
import { installSpecularAa } from "./game/specularAa";
import { startTheme } from "./lib/theme";
import "./styles.css";

installSpecularAa();

startTheme();
const router = createBrowserRouter(routes, { basename: import.meta.env.BASE_URL.replace(/\/$/, "") || "/" });
// The BAZE preview reads the app's pages from here. Keep this line; add pages in routes.tsx.
(window as any).__baze = { ...(window as any).__baze, routes: router.routes };

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// the intro theme starts with the first screen and is stopped when the race begins
if (!/\/controller\/?$/.test(location.pathname)) startMusic();

// Pages HTML/JS entry point refresh check: regenerate a fresh build hash so the served
// index HTML can be compared against the latest local build (dist/index.html).
void 0;
