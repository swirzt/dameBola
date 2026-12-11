import { contextBridge, ipcRenderer } from "electron";
import type {
  AlertShape,
  AppConfig,
  BuzzAlert,
  BuzzReply,
  ConnectionStatus,
  Peer,
  PeerBadge,
} from "@damebola/shared";

export interface AppStatePayload {
  config: AppConfig;
  peers: Peer[];
  alerts: BuzzAlert[];
  unreadCount: number;
  status: ConnectionStatus;
  statusDetail: string;
  lastReply: BuzzReply | null;
}

export interface TestAlertOptions {
  senderName?: string;
  shape?: AlertShape;
  color?: string;
  badgeLabel?: string;
  buzz?: boolean;
  buzzSound?: boolean;
}

const api = {
  getState: (): Promise<AppStatePayload> => ipcRenderer.invoke("state:get"),
  saveConfig: (
    partial: Partial<AppConfig>
  ): Promise<{ ok: boolean; error?: string; state?: AppStatePayload }> =>
    ipcRenderer.invoke("config:save", partial),
  savePeerBadge: (
    peerId: string,
    badge: PeerBadge | null
  ): Promise<{ ok: boolean; error?: string; state?: AppStatePayload }> =>
    ipcRenderer.invoke("badge:save", { peerId, badge }),
  sendBuzz: (toId: string, message?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("buzz:send", { toId, message }),
  replyAlert: (alertId: string, text?: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("alert:reply", { alertId, text }),
  dismissAlert: (alertId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("alert:dismiss", { alertId }),
  clearAlerts: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("alert:clear"),
  markAllRead: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("alert:markRead"),
  testFlash: (options?: TestAlertOptions): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("alert:test", options),
  hideWindow: (): Promise<void> => ipcRenderer.invoke("window:hide"),
  quitApp: (): Promise<void> => ipcRenderer.invoke("app:quit"),
  onStateChange: (callback: (state: AppStatePayload) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppStatePayload) => {
      callback(state);
    };
    ipcRenderer.on("state:update", handler);
    return () => ipcRenderer.off("state:update", handler);
  },
  onToast: (
    callback: (payload: { type: "info" | "success" | "error"; text: string }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { type: "info" | "success" | "error"; text: string }
    ) => {
      callback(payload);
    };
    ipcRenderer.on("toast:show", handler);
    return () => ipcRenderer.off("toast:show", handler);
  },
};

contextBridge.exposeInMainWorld("dameBola", api);
