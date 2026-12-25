import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { PinPage } from "./pages/PinPage";
import { CaptureOverlayPage } from "./pages/CaptureOverlayPage";
import { TrayPanelPage } from "./pages/TrayPanelPage";

const isPinWindow = window.location.hash === "#pin";
const isOverlayWindow = window.location.hash === "#capture-overlay";
const isTrayPanelWindow = window.location.hash === "#tray-panel";
document.documentElement.dataset.window = isPinWindow
  ? "pin"
  : isOverlayWindow
    ? "capture"
    : isTrayPanelWindow
      ? "tray-panel"
      : "main";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isPinWindow ? (
      <PinPage />
    ) : isOverlayWindow ? (
      <CaptureOverlayPage />
    ) : isTrayPanelWindow ? (
      <TrayPanelPage />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
