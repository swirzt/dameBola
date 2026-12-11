import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  AlertPosition,
  AppConfig,
  DEFAULT_ALERT_DURATION_MS,
  DEFAULT_LAN_PORT,
  DEFAULT_ROOM,
  normalizeServerUrl,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { CliOverrides } from "./cli";

export const DEFAULT_SHORTCUT = "CommandOrControl+Shift+B";

export function createDefaultConfig(): AppConfig {
  return {
    id: randomUUID(),
    name: "",
    room: DEFAULT_ROOM,
    mode: "lan",
    serverUrl: "",
    serverToken: "",
    lanPort: DEFAULT_LAN_PORT,
    alertDurationMs: DEFAULT_ALERT_DURATION_MS,
    alertPosition: "top-right",
    shortcut: DEFAULT_SHORTCUT,
    startMinimized: false,
  };
}

function isValidPosition(pos: unknown): pos is AlertPosition {
  return pos === "top-right" || pos === "center" || pos === "bottom-right";
}

export function loadConfig(configFilePath: string, overrides: CliOverrides = {}): AppConfig {
  const base = createDefaultConfig();
  let persisted: Partial<AppConfig> = {};

  try {
    if (fs.existsSync(configFilePath)) {
      const raw = fs.readFileSync(configFilePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        persisted = parsed as Partial<AppConfig>;
      }
    }
  } catch {
    persisted = {};
  }

  let serverUrl = "";
  const candidateUrl = overrides.serverUrl ?? persisted.serverUrl ?? "";
  if (candidateUrl) {
    try {
      serverUrl = normalizeServerUrl(candidateUrl);
    } catch {
      serverUrl = "";
    }
  }

  const mode =
    overrides.mode ??
    (persisted.mode === "server" && serverUrl ? "server" : "lan");

  const config: AppConfig = {
    id:
      typeof persisted.id === "string" && persisted.id.trim().length > 0
        ? persisted.id.trim()
        : base.id,
    name: sanitizeName(overrides.name ?? persisted.name ?? base.name),
    room: sanitizeRoom(overrides.room ?? persisted.room ?? base.room),
    mode: mode === "server" && !serverUrl ? "lan" : mode,
    serverUrl,
    serverToken:
      typeof (overrides.serverToken ?? persisted.serverToken) === "string"
        ? String(overrides.serverToken ?? persisted.serverToken).trim()
        : "",
    lanPort:
      typeof (overrides.lanPort ?? persisted.lanPort) === "number" &&
      Number.isInteger(overrides.lanPort ?? persisted.lanPort) &&
      (overrides.lanPort ?? persisted.lanPort)! > 0 &&
      (overrides.lanPort ?? persisted.lanPort)! <= 65535
        ? (overrides.lanPort ?? persisted.lanPort)!
        : base.lanPort,
    alertDurationMs:
      typeof (overrides.alertDurationMs ?? persisted.alertDurationMs) === "number" &&
      (overrides.alertDurationMs ?? persisted.alertDurationMs)! >= 1000 &&
      (overrides.alertDurationMs ?? persisted.alertDurationMs)! <= 60_000
        ? (overrides.alertDurationMs ?? persisted.alertDurationMs)!
        : base.alertDurationMs,
    alertPosition: isValidPosition(overrides.alertPosition ?? persisted.alertPosition)
      ? (overrides.alertPosition ?? persisted.alertPosition)!
      : base.alertPosition,
    shortcut:
      typeof persisted.shortcut === "string" && persisted.shortcut.trim().length > 0
        ? persisted.shortcut.trim()
        : base.shortcut,
    startMinimized: Boolean(overrides.startMinimized ?? persisted.startMinimized ?? false),
  };

  return config;
}

export function saveConfig(configFilePath: string, config: AppConfig): void {
  const dir = path.dirname(configFilePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configFilePath, JSON.stringify(config, null, 2), "utf8");
}
