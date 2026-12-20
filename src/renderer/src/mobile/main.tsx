import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { chooseApp } from "./choose-app";
import { startColorScheme } from "./color-scheme";
import { readShellBridge } from "./shell-bridge";
import "../theme-colors.css";
import "./core/base.css";

startColorScheme();

// 로드할 때 한 번 고른다. 고르지 않은 앱의 코드·CSS는 내려받지 않는다.
const kind = chooseApp({
  search: window.location.search,
  shell: readShellBridge(window as { McwShell?: unknown }),
  pointerFine: window.matchMedia("(pointer: fine)").matches,
});
const App =
  kind === "desk"
    ? lazy(() => import("./desk/DeskApp"))
    : kind === "embed"
      ? lazy(() => import("./embed/EmbedApp"))
      : kind === "flow"
        ? lazy(() => import("./flow/FlowApp"))
        : lazy(() => import("./phone/PhoneApp"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <App />
    </Suspense>
  </StrictMode>,
);
