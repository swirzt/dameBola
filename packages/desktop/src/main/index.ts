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
  AlertShape,
  AlertVisualPayload,
  AppConfig,
  BuzzAlert,
  ConnectionStatus,
  DEFAULT_ALERT_COLOR,
  PeerBadge,
  isValidAlertShape,
  normalizeServerUrl,
  sanitizeHexColor,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { getCliHelpText, parseCliArgs } from "./cli";
import { loadConfig, sanitizePeerBadge, sanitizePeerBadgesMap, saveConfig } from "./config";
import { AlertStore } from "./alertStore";
import { LanTransport } from "./lanTransport";
import { ServerTransport } from "./serverTransport";
import { Transport } from "./transport";
import { generateIconPng } from "./trayIcon";

const ALERT_WINDOW_WIDTH = 264;
const ALERT_WINDOW_HEIGHT = 268;
const ALERT_MARGIN = 24;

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
let buzzBorderWindow: BrowserWindow | null = null;
let alertHideTimer: NodeJS.Timeout | null = null;
let buzzHideTimer: NodeJS.Timeout | null = null;
let shakeInterval: NodeJS.Timeout | null = null;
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
    width: 400,
    height: 610,
    minWidth: 350,
    minHeight: 480,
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

function getActiveDisplay(): Electron.Display {
  const cursor = screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(cursor) ?? screen.getPrimaryDisplay();
}

function computeAlertBounds(display: Electron.Display): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const area = display.workArea;

  let x = area.x + area.width - ALERT_WINDOW_WIDTH - ALERT_MARGIN;
  let y = area.y + ALERT_MARGIN;

  if (config.alertPosition === "center") {
    x = Math.round(area.x + (area.width - ALERT_WINDOW_WIDTH) / 2);
    y = Math.round(area.y + (area.height - ALERT_WINDOW_HEIGHT) / 2);
  } else if (config.alertPosition === "bottom-right") {
    x = area.x + area.width - ALERT_WINDOW_WIDTH - ALERT_MARGIN;
    y = area.y + area.height - ALERT_WINDOW_HEIGHT - ALERT_MARGIN;
  }

  return { x, y, width: ALERT_WINDOW_WIDTH, height: ALERT_WINDOW_HEIGHT };
}

function createAlertWindow(): BrowserWindow {
  const bounds = computeAlertBounds(getActiveDisplay());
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

function createBuzzBorderWindow(): BrowserWindow {
  const area = getActiveDisplay().workArea;
  const win = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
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
      preload: path.join(__dirname, "..", "preload", "buzzPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setIgnoreMouseEvents(true);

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
      // ignore
    }
  }

  win.loadFile(path.join(__dirname, "..", "renderer", "buzzBorder.html"));

  win.on("closed", () => {
    buzzBorderWindow = null;
  });

  return win;
}

function stopWindowShake(): void {
  if (shakeInterval) {
    clearInterval(shakeInterval);
    shakeInterval = null;
  }
}

function startWindowBuzzShake(
  baseAlertBounds: { x: number; y: number; width: number; height: number }
): void {
  stopWindowShake();

  const mainVisible = Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()
  );
  const baseMainBounds = mainVisible && mainWindow ? mainWindow.getBounds() : null;

  const offsets = [
    [-14, 8],
    [14, -9],
    [-12, -8],
    [13, 9],
    [-11, 7],
    [11, -7],
    [-9, -6],
    [9, 6],
    [-8, 5],
    [8, -5],
    [-6, -4],
    [6, 4],
    [-5, 3],
    [5, -3],
    [-3, -2],
    [3, 2],
    [0, 0],
  ];

  let step = 0;
  shakeInterval = setInterval(() => {
    if (step >= offsets.length) {
      stopWindowShake();
      if (alertWindow && !alertWindow.isDestroyed()) {
        alertWindow.setBounds(baseAlertBounds);
      }
      if (baseMainBounds && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        mainWindow.setBounds(baseMainBounds);
      }
      return;
    }

    const [dx, dy] = offsets[step];
    step += 1;

    if (alertWindow && !alertWindow.isDestroyed() && alertWindow.isVisible()) {
      alertWindow.setBounds({
        x: baseAlertBounds.x + dx,
        y: baseAlertBounds.y + dy,
        width: baseAlertBounds.width,
        height: baseAlertBounds.height,
      });
    }

    if (baseMainBounds && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.setBounds({
        x: baseMainBounds.x + Math.round(dx * 0.7),
        y: baseMainBounds.y + Math.round(dy * 0.7),
        width: baseMainBounds.width,
        height: baseMainBounds.height,
      });
    }
  }, 36);
}

function triggerBuzzBorderOverlay(display: Electron.Display, color: string): void {
  if (!buzzBorderWindow || buzzBorderWindow.isDestroyed()) {
    buzzBorderWindow = createBuzzBorderWindow();
  }

  const area = display.workArea;
  buzzBorderWindow.setBounds({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
  });
  buzzBorderWindow.setIgnoreMouseEvents(true);

  const showBorder = () => {
    if (!buzzBorderWindow || buzzBorderWindow.isDestroyed()) return;
    buzzBorderWindow.webContents.send("buzz:trigger", color);
    buzzBorderWindow.showInactive();

    if (buzzHideTimer) {
      clearTimeout(buzzHideTimer);
    }
    buzzHideTimer = setTimeout(() => {
      if (buzzBorderWindow && !buzzBorderWindow.isDestroyed()) {
        buzzBorderWindow.hide();
      }
    }, 900);
  };

  if (buzzBorderWindow.webContents.isLoading()) {
    buzzBorderWindow.webContents.once("did-finish-load", showBorder);
  } else {
    showBorder();
  }
}

function hideAlertOverlay(): void {
  stopWindowShake();
  if (alertHideTimer) {
    clearTimeout(alertHideTimer);
    alertHideTimer = null;
  }
  if (buzzHideTimer) {
    clearTimeout(buzzHideTimer);
    buzzHideTimer = null;
  }
  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.hide();
  }
  if (buzzBorderWindow && !buzzBorderWindow.isDestroyed()) {
    buzzBorderWindow.hide();
  }
}

function resolveAlertVisual(
  senderName: string,
  fromId?: string,
  overrides?: {
    shape?: AlertShape;
    color?: string;
    badgeLabel?: string;
    message?: string;
    isReply?: boolean;
    buzz?: boolean;
    buzzSound?: boolean;
  }
): AlertVisualPayload {
  const badge: PeerBadge | undefined = fromId ? config.peerBadges[fromId] : undefined;
  const shape = overrides?.shape ?? badge?.shape ?? config.alertShape;
  const color = overrides?.color ?? badge?.color ?? config.alertColor ?? DEFAULT_ALERT_COLOR;
  const badgeLabel = overrides?.badgeLabel !== undefined ? overrides.badgeLabel : badge?.label;
  const buzz = overrides?.buzz ?? config.buzzEnabled;
  const buzzSound = overrides?.buzzSound ?? (buzz && config.buzzSoundEnabled);

  return {
    senderName: senderName || "Alguien",
    message: overrides?.message,
    isReply: overrides?.isReply,
    durationMs: config.alertDurationMs,
    shape,
    color,
    badgeLabel,
    buzz,
    buzzSound,
  };
}

function triggerVisualAlert(payload: AlertVisualPayload): void {
  if (!alertWindow || alertWindow.isDestroyed()) {
    alertWindow = createAlertWindow();
  }

  const display = getActiveDisplay();
  const bounds = computeAlertBounds(display);
  alertWindow.setBounds(bounds);

  try {
    alertWindow.setAlwaysOnTop(true, "screen-saver");
  } catch {
    alertWindow.setAlwaysOnTop(true);
  }

  const showAndFlash = () => {
    if (!alertWindow || alertWindow.isDestroyed()) return;
    alertWindow.webContents.send("alert:flash", payload);
    alertWindow.showInactive();

    if (payload.buzz) {
      startWindowBuzzShake(bounds);
      triggerBuzzBorderOverlay(display, payload.color);
    }

    if (alertHideTimer) {
      clearTimeout(alertHideTimer);
    }
    alertHideTimer = setTimeout(() => {
      hideAlertOverlay();
    }, payload.durationMs);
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
      ? snap.peers.slice(0, 10).map((peer) => {
          const badge = config.peerBadges[peer.id];
          const prefix = badge?.label ? `${badge.label} ` : "";
          return {
            label: `Llamar a ${prefix}${peer.name}`,
            click: () => {
              if (!transport) return;
              transport
                .sendBuzz(peer.id)
                .then(() => sendToast("success", `Alerta enviada a ${peer.name}`))
                .catch((err) => sendToast("error", String(err?.message ?? err)));
            },
          };
        })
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
      label: config.buzzEnabled ? "Zumbido de pantalla: ACTIVADO" : "Zumbido de pantalla: desactivado",
      type: "checkbox",
      checked: config.buzzEnabled,
      click: (item) => {
        config = { ...config, buzzEnabled: item.checked };
        saveConfig(configPath, config);
        broadcastState();
      },
    },
    {
      label: "Probar alerta",
      click: () => triggerVisualAlert(resolveAlertVisual(config.name || "Prueba")),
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
    triggerVisualAlert(resolveAlertVisual(alert.fromName, alert.fromId, { message: alert.message }));
  });

  transport.on("reply", (reply) => {
    store.setLastReply(reply);
    broadcastState();
    sendToast("success", `${reply.fromName}: "${reply.text}"`);
    triggerVisualAlert(
      resolveAlertVisual(reply.fromName, reply.fromId, {
        message: reply.text || "Ya voy!",
        isReply: true,
      })
    );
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

      const nextShape = isValidAlertShape(partial.alertShape)
        ? partial.alertShape
        : config.alertShape;

      const nextColor = sanitizeHexColor(partial.alertColor) ?? config.alertColor;

      const nextBuzzEnabled =
        typeof partial.buzzEnabled === "boolean" ? partial.buzzEnabled : config.buzzEnabled;

      const nextBuzzSoundEnabled =
        typeof partial.buzzSoundEnabled === "boolean"
          ? partial.buzzSoundEnabled
          : config.buzzSoundEnabled;

      const nextPeerBadges =
        partial.peerBadges !== undefined
          ? sanitizePeerBadgesMap(partial.peerBadges)
          : config.peerBadges;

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
        alertShape: nextShape,
        alertColor: nextColor,
        buzzEnabled: nextBuzzEnabled,
        buzzSoundEnabled: nextBuzzSoundEnabled,
        peerBadges: nextPeerBadges,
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
    "badge:save",
    (_event, payload: { peerId: string; badge: PeerBadge | null }) => {
      const peerId = typeof payload?.peerId === "string" ? payload.peerId.trim() : "";
      if (!peerId) {
        return { ok: false, error: "Usuario invalido." };
      }

      const nextBadges = { ...config.peerBadges };
      const cleanBadge = payload.badge ? sanitizePeerBadge(payload.badge) : null;
      if (cleanBadge) {
        nextBadges[peerId] = cleanBadge;
      } else {
        delete nextBadges[peerId];
      }

      config = { ...config, peerBadges: nextBadges };
      saveConfig(configPath, config);
      broadcastState();
      return { ok: true, state: getStatePayload() };
    }
  );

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

  ipcMain.handle(
    "alert:test",
    (
      _event,
      options?: {
        senderName?: string;
        shape?: AlertShape;
        color?: string;
        badgeLabel?: string;
        buzz?: boolean;
        buzzSound?: boolean;
      }
    ) => {
      const visual = resolveAlertVisual(
        options?.senderName || config.name || "Companero",
        undefined,
        options
      );
      triggerVisualAlert(visual);
      return { ok: true };
    }
  );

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
  if (!config.startMinimized || !config.name) {
    mainWindow.once("ready-to-show", () => {
      if (!config.startMinimized || !config.name) {
        mainWindow?.show();
      }
    });
  }

  alertWindow = createAlertWindow();
  buzzBorderWindow = createBuzzBorderWindow();

  await restartTransport();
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
