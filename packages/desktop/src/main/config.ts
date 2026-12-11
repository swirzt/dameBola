import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  AlertPosition,
  AppConfig,
  DEFAULT_ALERT_COLOR,
  DEFAULT_ALERT_DURATION_MS,
  DEFAULT_LAN_PORT,
  DEFAULT_ROOM,
  PeerBadge,
  isRecord,
  isValidAlertShape,
  normalizeServerUrl,
  sanitizeBadgeLabel,
  sanitizeHexColor,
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
    alertShape: "square",
    alertColor: DEFAULT_ALERT_COLOR,
    buzzEnabled: false,
    buzzSoundEnabled: true,
    peerBadges: {},
    shortcut: DEFAULT_SHORTCUT,
    startMinimized: false,
  };
}

function isValidPosition(pos: unknown): pos is AlertPosition {
  return pos === "top-right" || pos === "center" || pos === "bottom-right";
}

export function sanitizePeerBadge(raw: unknown): PeerBadge | null {
  if (!isRecord(raw)) return null;
  const badge: PeerBadge = {};
  if (isValidAlertShape(raw.shape)) {
    badge.shape = raw.shape;
  }
  const color = sanitizeHexColor(raw.color);
  if (color) {
    badge.color = color;
  }
  const label = sanitizeBadgeLabel(raw.label);
  if (label) {
    badge.label = label;
  }
  if (!badge.shape && !badge.color && !badge.label) {
    return null;
  }
  return badge;
}

export function sanitizePeerBadgesMap(raw: unknown): Record<string, PeerBadge> {
  if (!isRecord(raw)) return {};
  const result: Record<string, PeerBadge> = {};
  for (const [peerId, val] of Object.entries(raw)) {
    const cleanId = peerId.trim();
    if (!cleanId || cleanId.length > 64) continue;
    const cleanBadge = sanitizePeerBadge(val);
    if (cleanBadge) {
      result[cleanId] = cleanBadge;
    }
  }
  return result;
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

  const candidateShape = overrides.alertShape ?? persisted.alertShape;
  const candidateColor = sanitizeHexColor(persisted.alertColor);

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
    alertShape: isValidAlertShape(candidateShape) ? candidateShape : base.alertShape,
    alertColor: candidateColor ?? base.alertColor,
    buzzEnabled:
      typeof overrides.buzzEnabled === "boolean"
        ? overrides.buzzEnabled
        : typeof persisted.buzzEnabled === "boolean"
          ? persisted.buzzEnabled
          : base.buzzEnabled,
    buzzSoundEnabled:
      typeof persisted.buzzSoundEnabled === "boolean"
        ? persisted.buzzSoundEnabled
        : base.buzzSoundEnabled,
    peerBadges: sanitizePeerBadgesMap(persisted.peerBadges),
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
