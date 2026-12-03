import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { TitleHintLayer } from "@pm/ui/radix/title-hint";
import { App } from "@agent/src/app";
import { AgentPreferences } from "./pm/workspace-store";
import { PmServiceProvider } from "./pm/pm-client";
import "./index.css";

const container = document.getElementById("root");
if (!container) throw new Error("#root not found");

// Keep the existing `/agent/...` links: the route owns the mount and the nested
// <Routes> inside App resolves relative to it, like the former PM host route.
const router = createBrowserRouter([{ path: "/agent/*", element: <App /> }]);

createRoot(container).render(
  <StrictMode>
    <AgentPreferences>
      <PmServiceProvider>
        <TitleHintLayer />
        <RouterProvider router={router} />
      </PmServiceProvider>
    </AgentPreferences>
  </StrictMode>,
);

// The boot shell stays visible if module evaluation fails, so only remove it
// after React has accepted the first render.
requestAnimationFrame(() => document.getElementById("agent-web-boot")?.remove());
