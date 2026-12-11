import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("dameBolaAlert", {
  openApp: () => ipcRenderer.send("alert:clicked"),
  onStartFlash: (callback: (durationMs: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, durationMs: number) => {
      callback(durationMs);
    };
    ipcRenderer.on("alert:flash", handler);
    return () => ipcRenderer.off("alert:flash", handler);
  },
});
