// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 43157-43195.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import * as import_electron7 from "electron";

var MAC_PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_";
function checkPermissions() {
  const mic = import_electron7.systemPreferences.getMediaAccessStatus("microphone");
  const rows = [
    {
      name: "Microphone",
      status: mic === "granted" ? "ok" : "missing",
      help: "Needed to hear you while the hotkey is held."
    }
  ];
  if (process.platform === "darwin") {
    rows.push(
      {
        name: "Accessibility",
        status: import_electron7.systemPreferences.isTrustedAccessibilityClient(false) ? "ok" : "missing",
        help: "Needed to press Cmd+V for you."
      },
      {
        name: "Input Monitoring",
        status: "manual",
        help: "Needed to see the hotkey. macOS cannot report this: if the hotkey does nothing, enable Flow here."
      }
    );
  }
  return rows;
}
function openPermissionSettings(name) {
  const win = { Microphone: "ms-settings:privacy-microphone" };
  const mac = {
    Microphone: `${MAC_PANE}Microphone`,
    Accessibility: `${MAC_PANE}Accessibility`,
    "Input Monitoring": `${MAC_PANE}ListenEvent`
  };
  const panes = process.platform === "darwin" ? mac : win;
  if (!Object.hasOwn(panes, name)) throw new Error("This permission page is unavailable.");
  return import_electron7.shell.openExternal(panes[name]);
}

export { MAC_PANE, checkPermissions, openPermissionSettings };
