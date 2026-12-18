export const PROTOCOL_VERSION = 1;
export const DEFAULT_ROOM = "oficina";
export const DEFAULT_LAN_PORT = 45678;
export const DEFAULT_SERVER_PORT = 4567;
export const DEFAULT_ALERT_DURATION_MS = 5000;
export const LAN_HEARTBEAT_INTERVAL_MS = 3000;
export const LAN_PEER_TIMEOUT_MS = 10000;
export const MAX_NAME_LENGTH = 40;
export const MAX_ROOM_LENGTH = 40;
export const MAX_MESSAGE_LENGTH = 160;
export const MAX_BADGE_LABEL_LENGTH = 16;
export const DEFAULT_ALERT_COLOR = "#ff1e1e";
export const BROADCAST_TARGET_ID = "*";

export type ConnectionMode = "lan" | "server";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

export type AlertPosition = "top-right" | "center" | "bottom-right";

export const ALERT_SHAPES = ["square", "circle", "star", "triangle", "heart"] as const;
export type AlertShape = (typeof ALERT_SHAPES)[number];

export interface PeerBadge {
  shape?: AlertShape;
  color?: string;
  label?: string;
}

export interface AlertVisualPayload {
  senderName: string;
  message?: string;
  isReply?: boolean;
  durationMs: number;
  shape: AlertShape;
  color: string;
  badgeLabel?: string;
  buzz: boolean;
  buzzSound: boolean;
}

export interface Peer {
  id: string;
  name: string;
  room: string;
  lastSeen: number;
  address?: string;
  port?: number;
  mutedUntil?: number;
}

export interface BuzzAlert {
  id: string;
  fromId: string;
  fromName: string;
  toId: string;
  room: string;
  timestamp: number;
  message?: string;
  read: boolean;
  replied?: boolean;
}

export interface BuzzReply {
  alertId: string;
  fromId: string;
  fromName: string;
  toId: string;
  room: string;
  timestamp: number;
  text: string;
}

export interface AppConfig {
  id: string;
  name: string;
  room: string;
  mode: ConnectionMode;
  serverUrl: string;
  serverToken: string;
  lanPort: number;
  alertDurationMs: number;
  alertPosition: AlertPosition;
  alertShape: AlertShape;
  alertColor: string;
  buzzEnabled: boolean;
  buzzSoundEnabled: boolean;
  peerBadges: Record<string, PeerBadge>;
  shortcut: string;
  startMinimized: boolean;
}

// --- WebSocket Server Protocol ---

export type ClientToServerMessage =
  | {
      v: number;
      type: "join";
      id: string;
      name: string;
      room: string;
    }
  | {
      v: number;
      type: "update_profile";
      name: string;
      room: string;
    }
  | {
      v: number;
      type: "buzz";
      alertId: string;
      toId: string;
      message?: string;
      timestamp: number;
    }
  | {
      v: number;
      type: "reply";
      alertId: string;
      toId: string;
      text: string;
      timestamp: number;
    }
  | {
      v: number;
      type: "report_mute";
      targetId: string;
      reason?: string;
    }
  | {
      v: number;
      type: "ping";
      timestamp: number;
    };

export type ServerToClientMessage =
  | {
      v: number;
      type: "welcome";
      id: string;
      room: string;
      peers: Peer[];
    }
  | {
      v: number;
      type: "peers";
      room: string;
      peers: Peer[];
    }
  | {
      v: number;
      type: "buzz";
      alertId: string;
      fromId: string;
      fromName: string;
      toId: string;
      room: string;
      message?: string;
      broadcast?: boolean;
      timestamp: number;
    }
  | {
      v: number;
      type: "reply";
      alertId: string;
      fromId: string;
      fromName: string;
      toId: string;
      room: string;
      text: string;
      timestamp: number;
    }
  | {
      v: number;
      type: "mute_status";
      mutedUntil: number;
      reason: string;
    }
  | {
      v: number;
      type: "room_notice";
      level: "info" | "warn";
      message: string;
      targetId?: string;
      votes?: number;
      required?: number;
    }
  | {
      v: number;
      type: "pong";
      timestamp: number;
    }
  | {
      v: number;
      type: "error";
      code: string;
      message: string;
      mutedUntil?: number;
    };

// --- LAN UDP Protocol ---

export type LanPacket =
  | {
      app: "damebola";
      v: number;
      type: "hello";
      id: string;
      name: string;
      room: string;
      timestamp: number;
    }
  | {
      app: "damebola";
      v: number;
      type: "bye";
      id: string;
      room: string;
      timestamp: number;
    }
  | {
      app: "damebola";
      v: number;
      type: "buzz";
      alertId: string;
      fromId: string;
      fromName: string;
      toId: string;
      room: string;
      message?: string;
      timestamp: number;
    }
  | {
      app: "damebola";
      v: number;
      type: "reply";
      alertId: string;
      fromId: string;
      fromName: string;
      toId: string;
      room: string;
      text: string;
      timestamp: number;
    };

export function sanitizeName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
}

export function sanitizeRoom(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_ROOM;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, MAX_ROOM_LENGTH);
  return cleaned || DEFAULT_ROOM;
}

export function sanitizeMessage(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE_LENGTH);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function isValidAlertShape(value: unknown): value is AlertShape {
  return typeof value === "string" && (ALERT_SHAPES as readonly string[]).includes(value);
}

export function sanitizeHexColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return undefined;
}

export function sanitizeBadgeLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, MAX_BADGE_LABEL_LENGTH);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  let candidate = trimmed;
  if (/^http:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^http:\/\//i, "ws://");
  } else if (/^https:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^https:\/\//i, "wss://");
  } else if (!/^wss?:\/\//i.test(candidate)) {
    candidate = `ws://${candidate}`;
  }

  // Validate using URL constructor
  const parsed = new URL(candidate);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Protocolo no soportado: ${parsed.protocol}`);
  }
  return parsed.toString();
}

export function safeJsonParse(raw: string | Buffer): unknown {
  try {
    const str = typeof raw === "string" ? raw : raw.toString("utf8");
    return JSON.parse(str);
  } catch {
    return null;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isLanPacket(value: unknown): value is LanPacket {
  if (!isRecord(value)) return false;
  if (value.app !== "damebola" || value.v !== PROTOCOL_VERSION) return false;
  if (typeof value.type !== "string" || typeof value.room !== "string") return false;

  switch (value.type) {
    case "hello":
      return typeof value.id === "string" && typeof value.name === "string";
    case "bye":
      return typeof value.id === "string";
    case "buzz":
      return (
        typeof value.alertId === "string" &&
        typeof value.fromId === "string" &&
        typeof value.fromName === "string" &&
        typeof value.toId === "string"
      );
    case "reply":
      return (
        typeof value.alertId === "string" &&
        typeof value.fromId === "string" &&
        typeof value.fromName === "string" &&
        typeof value.toId === "string" &&
        typeof value.text === "string"
      );
    default:
      return false;
  }
}
