import { contextBridge, ipcRenderer } from "electron";
import type { AlertVisualPayload } from "@damebola/shared";

contextBridge.exposeInMainWorld("dameBolaAlert", {
  openApp: () => ipcRenderer.send("alert:clicked"),
  onStartFlash: (callback: (payload: AlertVisualPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AlertVisualPayload) => {
      callback(payload);
    };
    ipcRenderer.on("alert:flash", handler);
    return () => ipcRenderer.off("alert:flash", handler);
  },
});
