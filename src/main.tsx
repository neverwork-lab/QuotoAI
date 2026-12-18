import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import React from "react";
import ReactDOM from "react-dom/client";
import "./i18n";
import App from "./App";
import { TrayPopoverApp } from "./components/TrayPopoverApp";
import { isTauriRuntime } from "./services/tauriApi";

function isTrayPopoverWindow(): boolean {
  if (isTauriRuntime()) {
    try {
      return getCurrentWebviewWindow().label === "tray-popover";
    } catch {
      return false;
    }
  }
  return new URLSearchParams(window.location.search).get("view") === "tray";
}

const trayMode = isTrayPopoverWindow();
if (trayMode) {
  document.documentElement.classList.add("tray-popover-root");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {trayMode ? <TrayPopoverApp /> : <App />}
  </React.StrictMode>,
);

document.documentElement.dataset.quotoaiReady = "1";

const SHELL_SELECTOR = ".app-shell, .tray-popover-window";
let paintProbeToken = 0;

/** Focus / visibility self-check: empty DOM or frozen compositor → reload. */
function recoverIfBlankOrFrozen() {
  if (document.visibilityState === "hidden") {
    return;
  }

  const root = document.getElementById("root");
  if (
    !root ||
    root.childElementCount === 0 ||
    !root.querySelector(SHELL_SELECTOR) ||
    root.getBoundingClientRect().height < 8
  ) {
    location.reload();
    return;
  }

  // White frame with intact DOM: compositor stopped painting (common after sleep).
  const token = ++paintProbeToken;
  let painted = false;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      painted = true;
    });
  });
  window.setTimeout(() => {
    if (token === paintProbeToken && !painted) {
      location.reload();
    }
  }, 1500);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    recoverIfBlankOrFrozen();
  }
});
window.addEventListener("focus", recoverIfBlankOrFrozen);
