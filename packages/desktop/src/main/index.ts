import path from "node:path";
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from "electron";
import {
  AppConfig,
  BuzzAlert,
  ConnectionStatus,
  normalizeServerUrl,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { getCliHelpText, parseCliArgs } from "./cli";
import { loadConfig, saveConfig } from "./config";
import { AlertStore } from "./alertStore";
import { LanTransport } from "./lanTransport";
import { ServerTransport } from "./serverTransport";
import { Transport } from "./transport";
import { generateIconPng } from "./trayIcon";

const ALERT_SQUARE_SIZE = 180;
const ALERT_MARGIN = 28;

const cliOverrides = parseCliArgs(process.argv.slice(1));
if (cliOverrides.showHelp) {
  console.log(getCliHelpText());
  app.quit();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let configPath = "";
let config: AppConfig;
const store = new AlertStore();
let transport: Transport | null = null;
let connectionStatus: ConnectionStatus = "disconnected";
let statusDetail = "Sin iniciar";

let mainWindow: BrowserWindow | null = null;
let alertWindow: BrowserWindow | null = null;
let alertHideTimer: NodeJS.Timeout | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let registeredShortcut = "";

let normalTrayIcon: Electron.NativeImage;
let alertTrayIcon: Electron.NativeImage;
let appWindowIcon: Electron.NativeImage;

function buildIcons(): void {
  const traySize = process.platform === "darwin" ? 22 : 32;
  normalTrayIcon = nativeImage.createFromBuffer(generateIconPng(traySize, false));
  alertTrayIcon = nativeImage.createFromBuffer(generateIconPng(traySize, true));
  appWindowIcon = nativeImage.createFromBuffer(generateIconPng(128, false));
}

function getStatePayload() {
  const snap = store.getSnapshot();
  return {
    config,
    peers: snap.peers,
    alerts: snap.alerts,
    unreadCount: snap.unreadCount,
    status: connectionStatus,
    statusDetail,
    lastReply: snap.lastReply,
  };
}

function broadcastState(): void {
  updateTrayUi();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("state:update", getStatePayload());
  }
}

function sendToast(type: "info" | "success" | "error", text: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("toast:show", { type, text });
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 390,
    height: 580,
    minWidth: 340,
    minHeight: 460,
    title: "DameBola",
    icon: appWindowIcon,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#0f172a",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "mainPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));

  win.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on("show", () => {
    store.markAllRead();
    broadcastState();
  });

  win.on("focus", () => {
    if (store.getUnreadCount() > 0) {
      store.markAllRead();
      broadcastState();
    }
  });

  return win;
}

function computeAlertBounds(): { x: number; y: number; width: number; height: number } {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor) ?? screen.getPrimaryDisplay();
  const area = display.workArea;

  let x = area.x + area.width - ALERT_SQUARE_SIZE - ALERT_MARGIN;
  let y = area.y + ALERT_MARGIN;

  if (config.alertPosition === "center") {
    x = Math.round(area.x + (area.width - ALERT_SQUARE_SIZE) / 2);
    y = Math.round(area.y + (area.height - ALERT_SQUARE_SIZE) / 2);
  } else if (config.alertPosition === "bottom-right") {
    x = area.x + area.width - ALERT_SQUARE_SIZE - ALERT_MARGIN;
    y = area.y + area.height - ALERT_SQUARE_SIZE - ALERT_MARGIN;
  }

  return { x, y, width: ALERT_SQUARE_SIZE, height: ALERT_SQUARE_SIZE };
}

function createAlertWindow(): BrowserWindow {
  const bounds = computeAlertBounds();
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "alertPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  try {
    win.setAlwaysOnTop(true, "screen-saver");
  } catch {
    win.setAlwaysOnTop(true);
  }

  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    try {
      win.setVisibleOnAllWorkspaces(true);
    } catch {
      // Ignore on unsupported Linux window managers
    }
  }

  win.loadFile(path.join(__dirname, "..", "renderer", "alert.html"));

  win.on("closed", () => {
    alertWindow = null;
  });

  return win;
}

function hideAlertOverlay(): void {
  if (alertHideTimer) {
    clearTimeout(alertHideTimer);
    alertHideTimer = null;
  }
  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.hide();
  }
}

function triggerRedFlashOverlay(durationMs = config.alertDurationMs): void {
  if (!alertWindow || alertWindow.isDestroyed()) {
    alertWindow = createAlertWindow();
  }

  const bounds = computeAlertBounds();
  alertWindow.setBounds(bounds);

  try {
    alertWindow.setAlwaysOnTop(true, "screen-saver");
  } catch {
    alertWindow.setAlwaysOnTop(true);
  }

  const showAndFlash = () => {
    if (!alertWindow || alertWindow.isDestroyed()) return;
    alertWindow.webContents.send("alert:flash", durationMs);
    alertWindow.showInactive();

    if (alertHideTimer) {
      clearTimeout(alertHideTimer);
    }
    alertHideTimer = setTimeout(() => {
      hideAlertOverlay();
    }, durationMs);
  };

  if (alertWindow.webContents.isLoading()) {
    alertWindow.webContents.once("did-finish-load", showAndFlash);
  } else {
    showAndFlash();
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  store.markAllRead();
  broadcastState();
}

function toggleMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showMainWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    showMainWindow();
  }
}

function updateTrayUi(): void {
  if (!tray) return;

  const snap = store.getSnapshot();
  const hasUnread = snap.unreadCount > 0;
  tray.setImage(hasUnread ? alertTrayIcon : normalTrayIcon);

  const modeLabel = config.mode === "server" ? "Server" : "LAN";
  const tooltip = hasUnread
    ? `DameBola - ${snap.unreadCount} persona(s) te solicitan!`
    : `DameBola (${modeLabel}) - ${snap.peers.length} online`;
  tray.setToolTip(tooltip);

  const peerItems: Electron.MenuItemConstructorOptions[] =
    snap.peers.length > 0
      ? snap.peers.slice(0, 10).map((peer) => ({
          label: `Llamar a ${peer.name}`,
          click: () => {
            if (!transport) return;
            transport
              .sendBuzz(peer.id)
              .then(() => sendToast("success", `Alerta enviada a ${peer.name}`))
              .catch((err) => sendToast("error", String(err?.message ?? err)));
          },
        }))
      : [{ label: "Nadie online todavia", enabled: false }];

  const menu = Menu.buildFromTemplate([
    {
      label: hasUnread
        ? `Ver quien te solicita (${snap.unreadCount})`
        : "Abrir DameBola",
      click: () => showMainWindow(),
    },
    { type: "separator" },
    {
      label: `Online (${snap.peers.length})`,
      submenu: peerItems,
    },
    {
      label: "Probar cuadrado rojo",
      click: () => triggerRedFlashOverlay(),
    },
    { type: "separator" },
    {
      label: "Salir",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray(): void {
  tray = new Tray(normalTrayIcon);
  tray.on("click", () => {
    toggleMainWindow();
  });
  tray.on("double-click", () => {
    showMainWindow();
  });
  updateTrayUi();
}

function registerAppShortcut(): void {
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      // ignore
    }
    registeredShortcut = "";
  }

  if (!config.shortcut) return;

  try {
    const ok = globalShortcut.register(config.shortcut, () => {
      toggleMainWindow();
    });
    if (ok) {
      registeredShortcut = config.shortcut;
    }
  } catch {
    // Ignore invalid shortcut or OS restriction
  }
}

async function restartTransport(): Promise<void> {
  if (transport) {
    const old = transport;
    transport = null;
    old.removeAllListeners();
    await old.stop();
  }

  store.setPeers([]);

  if (!config.name) {
    connectionStatus = "disconnected";
    statusDetail = "Configura tu nombre para conectarte";
    broadcastState();
    return;
  }

  const profile = {
    id: config.id,
    name: config.name,
    room: config.room,
  };

  if (config.mode === "server" && config.serverUrl) {
    transport = new ServerTransport({
      profile,
      serverUrl: config.serverUrl,
      token: config.serverToken,
    });
  } else {
    transport = new LanTransport({
      profile,
      port: config.lanPort,
    });
  }

  transport.on("peers", (peers) => {
    store.setPeers(peers);
    broadcastState();
  });

  transport.on("status", (status, detail) => {
    connectionStatus = status;
    statusDetail = detail ?? "";
    broadcastState();
  });

  transport.on("buzz", (alert: BuzzAlert) => {
    store.addAlert(alert);
    broadcastState();
    triggerRedFlashOverlay(config.alertDurationMs);
  });

  transport.on("reply", (reply) => {
    store.setLastReply(reply);
    broadcastState();
    sendToast("success", `${reply.fromName}: "${reply.text}"`);
  });

  transport.on("error", (message) => {
    sendToast("error", message);
  });

  try {
    await transport.start();
  } catch (err) {
    connectionStatus = "error";
    statusDetail = err instanceof Error ? err.message : String(err);
    broadcastState();
  }
}

function setupIpc(): void {
  ipcMain.handle("state:get", () => getStatePayload());

  ipcMain.handle("config:save", async (_event, partial: Partial<AppConfig>) => {
    try {
      const nextName = sanitizeName(partial.name ?? config.name);
      if (!nextName) {
        return { ok: false, error: "Ingresa tu nombre para continuar." };
      }

      const nextRoom = sanitizeRoom(partial.room ?? config.room);
      const nextMode = partial.mode ?? config.mode;
      let nextServerUrl = config.serverUrl;

      if (partial.serverUrl !== undefined) {
        nextServerUrl = partial.serverUrl.trim()
          ? normalizeServerUrl(partial.serverUrl)
          : "";
      }

      if (nextMode === "server" && !nextServerUrl) {
        return { ok: false, error: "Ingresa la URL del servidor (ej: wss://mi-server:4567)." };
      }

      const nextLanPort =
        typeof partial.lanPort === "number" &&
        Number.isInteger(partial.lanPort) &&
        partial.lanPort > 0 &&
        partial.lanPort <= 65535
          ? partial.lanPort
          : config.lanPort;

      const nextDuration =
        typeof partial.alertDurationMs === "number" &&
        partial.alertDurationMs >= 1000 &&
        partial.alertDurationMs <= 60_000
          ? partial.alertDurationMs
          : config.alertDurationMs;

      const nextPosition =
        partial.alertPosition === "top-right" ||
        partial.alertPosition === "center" ||
        partial.alertPosition === "bottom-right"
          ? partial.alertPosition
          : config.alertPosition;

      const transportChanged =
        nextMode !== config.mode ||
        nextServerUrl !== config.serverUrl ||
        (partial.serverToken ?? config.serverToken) !== config.serverToken ||
        nextLanPort !== config.lanPort ||
        !config.name;

      const profileChanged = nextName !== config.name || nextRoom !== config.room;

      config = {
        ...config,
        name: nextName,
        room: nextRoom,
        mode: nextMode,
        serverUrl: nextServerUrl,
        serverToken:
          partial.serverToken !== undefined
            ? partial.serverToken.trim()
            : config.serverToken,
        lanPort: nextLanPort,
        alertDurationMs: nextDuration,
        alertPosition: nextPosition,
      };

      saveConfig(configPath, config);

      if (transportChanged || !transport) {
        await restartTransport();
      } else if (profileChanged) {
        transport.updateProfile({
          id: config.id,
          name: config.name,
          room: config.room,
        });
      }

      broadcastState();
      return { ok: true, state: getStatePayload() };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "No se pudo guardar la configuracion.",
      };
    }
  });

  ipcMain.handle(
    "buzz:send",
    async (_event, payload: { toId: string; message?: string }) => {
      if (!transport) {
        return { ok: false, error: "Todavia no estas conectado." };
      }
      try {
        await transport.sendBuzz(payload.toId, payload.message);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Error enviando alerta.",
        };
      }
    }
  );

  ipcMain.handle(
    "alert:reply",
    async (_event, payload: { alertId: string; text?: string }) => {
      const alert = store.markReplied(payload.alertId);
      if (alert && transport) {
        await transport.sendReply(alert.fromId, alert.id, payload.text ?? "Ya voy!");
      }
      broadcastState();
      return { ok: true };
    }
  );

  ipcMain.handle("alert:dismiss", (_event, payload: { alertId: string }) => {
    store.dismissAlert(payload.alertId);
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle("alert:clear", () => {
    store.clearAlerts();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle("alert:markRead", () => {
    store.markAllRead();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle("alert:test", () => {
    triggerRedFlashOverlay(config.alertDurationMs);
    return { ok: true };
  });

  ipcMain.handle("window:hide", () => {
    mainWindow?.hide();
  });

  ipcMain.handle("app:quit", () => {
    isQuitting = true;
    app.quit();
  });

  ipcMain.on("alert:clicked", () => {
    hideAlertOverlay();
    showMainWindow();
  });
}

app.on("second-instance", () => {
  showMainWindow();
});

app.whenReady().then(async () => {
  configPath = path.join(app.getPath("userData"), "config.json");
  config = loadConfig(configPath, cliOverrides);

  buildIcons();
  setupIpc();
  createTray();
  registerAppShortcut();

  mainWindow = createMainWindow();
  alertWindow = createAlertWindow();

  await restartTransport();

  if (!config.startMinimized || !config.name) {
    mainWindow.once("ready-to-show", () => {
      if (!config.startMinimized || !config.name) {
        mainWindow?.show();
      }
    });
  }
});

app.on("activate", () => {
  showMainWindow();
});

app.on("before-quit", async () => {
  isQuitting = true;
  hideAlertOverlay();
  globalShortcut.unregisterAll();
  if (transport) {
    const active = transport;
    transport = null;
    await active.stop().catch(() => {});
  }
});

app.on("window-all-closed", () => {
  // Mantener corriendo en la bandeja del sistema en Windows, macOS y Linux
});
