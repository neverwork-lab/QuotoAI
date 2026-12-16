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
