import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import {
  BuzzAlert,
  BuzzReply,
  ClientToServerMessage,
  ConnectionStatus,
  PROTOCOL_VERSION,
  Peer,
  isRecord,
  normalizeServerUrl,
  safeJsonParse,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { Transport, TransportProfile } from "./transport";

export interface ServerTransportOptions {
  profile: TransportProfile;
  serverUrl: string;
  token?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export class ServerTransport extends EventEmitter implements Transport {
  private profile: TransportProfile;
  private readonly serverUrl: string;
  private readonly token: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private stopped = true;
  private peers: Peer[] = [];
  private status: ConnectionStatus = "disconnected";

  constructor(options: ServerTransportOptions) {
    super();
    this.profile = {
      id: options.profile.id,
      name: sanitizeName(options.profile.name),
      room: sanitizeRoom(options.profile.room),
    };
    this.serverUrl = normalizeServerUrl(options.serverUrl);
    this.token = (options.token ?? "").trim();
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 15_000;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  getPeers(): Peer[] {
    return this.peers.filter((p) => p.id !== this.profile.id);
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.reconnectAttempts = 0;
    this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      await new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        socket.once("close", () => resolve());
        try {
          socket.close();
        } catch {
          resolve();
        }
      });
    }

    this.peers = [];
    this.emit("peers", []);
    this.setStatus("disconnected");
  }

  updateProfile(profile: TransportProfile): void {
    this.profile = {
      id: profile.id,
      name: sanitizeName(profile.name),
      room: sanitizeRoom(profile.room),
    };

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.profile.name) {
      this.send({
        v: PROTOCOL_VERSION,
        type: "update_profile",
        name: this.profile.name,
        room: this.profile.room,
      });
    }
  }

  async sendBuzz(toId: string, message?: string): Promise<string> {
    const alertId = randomUUID();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("No conectado al servidor.");
    }

    this.send({
      v: PROTOCOL_VERSION,
      type: "buzz",
      alertId,
      toId,
      message: sanitizeMessage(message),
      timestamp: Date.now(),
    });
    return alertId;
  }

  async sendReply(toId: string, alertId: string, text = "Ya voy!"): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    this.send({
      v: PROTOCOL_VERSION,
      type: "reply",
      alertId,
      toId,
      text: sanitizeMessage(text) ?? "Ya voy!",
      timestamp: Date.now(),
    });
  }

  private connect(): void {
    if (this.stopped) return;
    this.setStatus("connecting", `Conectando a ${this.serverUrl}...`);

    const headers: Record<string, string> = {};
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    const ws = new WebSocket(this.serverUrl, { headers });
    this.ws = ws;

    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.reconnectAttempts = 0;
      this.setStatus("connected", `Conectado a ${this.serverUrl}`);

      if (this.profile.name) {
        this.send({
          v: PROTOCOL_VERSION,
          type: "join",
          id: this.profile.id,
          name: this.profile.name,
          room: this.profile.room,
        });
      }
    });

    ws.on("message", (raw) => {
      if (this.ws !== ws) return;
      this.handleMessage(raw);
    });

    ws.on("close", (code, reasonBuf) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.peers = [];
      this.emit("peers", []);

      if (this.stopped) {
        this.setStatus("disconnected");
        return;
      }

      if (code === 4001) {
        this.setStatus("error", "Token rechazado por el servidor.");
        this.emit("error", "Token rechazado por el servidor.");
        return;
      }

      const reason = reasonBuf.toString("utf8");
      this.scheduleReconnect(reason ? `Desconectado (${reason})` : "Reconectando...");
    });

    ws.on("error", (err) => {
      if (this.ws !== ws) return;
      this.setStatus("error", `Error de conexion: ${err.message}`);
    });
  }

  private scheduleReconnect(detail: string): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, this.reconnectAttempts)
    );
    this.reconnectAttempts += 1;
    this.setStatus("connecting", `${detail} (reintento en ${Math.round(delay / 1000)}s)`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private handleMessage(raw: WebSocket.RawData): void {
    const str = Buffer.isBuffer(raw)
      ? raw.toString("utf8")
      : Array.isArray(raw)
        ? Buffer.concat(raw).toString("utf8")
        : String(raw);

    const msg = safeJsonParse(str);
    if (!isRecord(msg) || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "welcome":
      case "peers": {
        if (Array.isArray(msg.peers)) {
          this.peers = msg.peers
            .filter(
              (p): p is Peer =>
                isRecord(p) && typeof p.id === "string" && typeof p.name === "string"
            )
            .map((p) => ({
              id: p.id,
              name: sanitizeName(p.name),
              room: sanitizeRoom(p.room),
              lastSeen: typeof p.lastSeen === "number" ? p.lastSeen : Date.now(),
            }));
          this.emit("peers", this.getPeers());
        }
        return;
      }

      case "buzz": {
        if (
          typeof msg.alertId === "string" &&
          typeof msg.fromId === "string" &&
          typeof msg.fromName === "string"
        ) {
          const alert: BuzzAlert = {
            id: msg.alertId,
            fromId: msg.fromId,
            fromName: sanitizeName(msg.fromName) || "Alguien",
            toId: this.profile.id,
            room: sanitizeRoom(msg.room),
            timestamp: typeof msg.timestamp === "number" ? msg.timestamp : Date.now(),
            message: sanitizeMessage(msg.message),
            read: false,
          };
          this.emit("buzz", alert);
        }
        return;
      }

      case "reply": {
        if (
          typeof msg.alertId === "string" &&
          typeof msg.fromId === "string" &&
          typeof msg.fromName === "string"
        ) {
          const reply: BuzzReply = {
            alertId: msg.alertId,
            fromId: msg.fromId,
            fromName: sanitizeName(msg.fromName) || "Alguien",
            toId: this.profile.id,
            room: sanitizeRoom(msg.room),
            timestamp: typeof msg.timestamp === "number" ? msg.timestamp : Date.now(),
            text: sanitizeMessage(msg.text) ?? "Ya voy!",
          };
          this.emit("reply", reply);
        }
        return;
      }

      case "error": {
        if (typeof msg.message === "string") {
          this.emit("error", msg.message);
        }
        return;
      }
    }
  }

  private send(msg: ClientToServerMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    this.status = status;
    this.emit("status", status, detail);
  }
}
