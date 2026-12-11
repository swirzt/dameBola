import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("dameBolaBuzz", {
  onTrigger: (callback: (color: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, color: string) => {
      callback(color);
    };
    ipcRenderer.on("buzz:trigger", handler);
    return () => ipcRenderer.off("buzz:trigger", handler);
  },
});
