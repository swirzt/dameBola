import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  BROADCAST_TARGET_ID,
  DEFAULT_ROOM,
  DEFAULT_SERVER_PORT,
  PROTOCOL_VERSION,
  Peer,
  ServerToClientMessage,
  isRecord,
  safeJsonParse,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { ModerationManager, ModerationOptions, formatDurationEs } from "./moderation";

export interface DameBolaServerOptions {
  port?: number;
  host?: string;
  token?: string;
  publicDir?: string;
  heartbeatIntervalMs?: number;
  moderation?: ModerationOptions;
  logger?: (msg: string) => void;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

interface ConnectedClient {
  ws: WebSocket;
  id: string;
  name: string;
  room: string;
  joined: boolean;
  alive: boolean;
  lastSeen: number;
  buzzTimestamps: number[];
}

export class DameBolaServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly token: string;
  private readonly publicDir: string;
  private readonly heartbeatIntervalMs: number;
  private readonly moderation: ModerationManager;
  private readonly log: (msg: string) => void;

  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly unmuteTimers = new Map<string, NodeJS.Timeout>();
  private readonly clients = new Map<WebSocket, ConnectedClient>();
  private startedAt = Date.now();

  constructor(options: DameBolaServerOptions = {}) {
    this.host = options.host ?? "0.0.0.0";
    this.requestedPort = options.port ?? DEFAULT_SERVER_PORT;
    this.token = (options.token ?? "").trim();
    this.publicDir = path.resolve(options.publicDir ?? path.join(__dirname, "..", "public"));
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.moderation = new ModerationManager(options.moderation);
    this.log = options.logger ?? ((msg) => console.log(`[damebola-server] ${msg}`));
  }

  getPort(): number {
    const addr = this.httpServer?.address();
    if (addr && typeof addr === "object") {
      return addr.port;
    }
    return this.requestedPort;
  }

  getStats(): { clients: number; rooms: number; uptimeSeconds: number } {
    const rooms = new Set<string>();
    let joinedCount = 0;
    for (const client of this.clients.values()) {
      if (client.joined) {
        joinedCount += 1;
        rooms.add(client.room);
      }
    }
    return {
      clients: joinedCount,
      rooms: rooms.size,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }

  async start(): Promise<{ host: string; port: number }> {
    this.startedAt = Date.now();

    this.httpServer = http.createServer((req, res) => {
      this.handleHttpRequest(req, res);
    });

    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: 16 * 1024,
    });

    this.wss.on("connection", (ws, req) => {
      if (!this.isAuthorized(req)) {
        this.send(ws, {
          v: PROTOCOL_VERSION,
          type: "error",
          code: "UNAUTHORIZED",
          message: "Token invalido o faltante.",
        });
        ws.close(4001, "Unauthorized");
        return;
      }

      const client: ConnectedClient = {
        ws,
        id: randomUUID(),
        name: "",
        room: DEFAULT_ROOM,
        joined: false,
        alive: true,
        lastSeen: Date.now(),
        buzzTimestamps: [],
      };
      this.clients.set(ws, client);

      ws.on("pong", () => {
        client.alive = true;
        client.lastSeen = Date.now();
      });

      ws.on("message", (raw) => {
        client.alive = true;
        client.lastSeen = Date.now();
        this.handleMessage(client, raw);
      });

      ws.on("close", () => {
        const wasJoined = client.joined;
        const prevRoom = client.room;
        this.clients.delete(ws);
        if (wasJoined) {
          this.log(`- ${client.name} salio de #${prevRoom}`);
          this.broadcastPeers(prevRoom);
        }
      });

      ws.on("error", () => {
        // Handled by close event
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const [ws, client] of this.clients.entries()) {
        if (!client.alive) {
          ws.terminate();
          continue;
        }
        client.alive = false;
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once("error", reject);
      this.httpServer!.listen(this.requestedPort, this.host, () => {
        this.httpServer!.off("error", reject);
        resolve();
      });
    });

    const port = this.getPort();
    this.log(`Escuchando en ws://${this.host}:${port} (auth: ${this.token ? "si" : "no"})`);
    return { host: this.host, port };
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const timer of this.unmuteTimers.values()) {
      clearTimeout(timer);
    }
    this.unmuteTimers.clear();

    for (const ws of this.clients.keys()) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.clients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
  }

  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method Not Allowed");
      return;
    }

    let urlPath = "/";
    try {
      urlPath = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      urlPath = "/";
    }

    if (urlPath === "/health") {
      const stats = this.getStats();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(method === "HEAD" ? undefined : JSON.stringify({ ok: true, ...stats }));
      return;
    }

    if (urlPath === "/api/config") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(
        method === "HEAD"
          ? undefined
          : JSON.stringify({ authRequired: Boolean(this.token), defaultRoom: DEFAULT_ROOM })
      );
      return;
    }

    const relativePath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const resolved = path.resolve(this.publicDir, relativePath);

    // Prevent path traversal outside publicDir
    if (
      resolved !== this.publicDir &&
      !resolved.startsWith(`${this.publicDir}${path.sep}`)
    ) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let filePath = resolved;
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      // Fallback to index.html for clean routes without file extension
      if (!path.extname(relativePath)) {
        filePath = path.join(this.publicDir, "index.html");
      } else {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("DameBola Server activo.\n");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const cacheControl = ext === ".html" || ext === ".js" || ext === ".css" ? "no-cache" : "public, max-age=3600";

    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": content.length,
      "Cache-Control": cacheControl,
    });
    res.end(method === "HEAD" ? undefined : content);
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    if (!this.token) return true;

    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string") {
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (match && match[1].trim() === this.token) {
        return true;
      }
    }

    try {
      const parsed = new URL(req.url ?? "/", "http://localhost");
      if (parsed.searchParams.get("token") === this.token) {
        return true;
      }
    } catch {
      // ignore invalid URL
    }

    return false;
  }

  private handleMessage(client: ConnectedClient, raw: unknown): void {
    const str = Buffer.isBuffer(raw)
      ? raw.toString("utf8")
      : Array.isArray(raw)
        ? Buffer.concat(raw).toString("utf8")
        : String(raw);

    const data = safeJsonParse(str);
    if (!isRecord(data) || typeof data.type !== "string") {
      this.send(client.ws, {
        v: PROTOCOL_VERSION,
        type: "error",
        code: "BAD_MESSAGE",
        message: "Mensaje JSON invalido.",
      });
      return;
    }

    switch (data.type) {
      case "ping": {
        this.send(client.ws, {
          v: PROTOCOL_VERSION,
          type: "pong",
          timestamp: Date.now(),
        });
        return;
      }

      case "join": {
        const name = sanitizeName(data.name);
        if (!name) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: "INVALID_NAME",
            message: "El nombre es obligatorio.",
          });
          return;
        }

        const requestedId =
          typeof data.id === "string" && data.id.trim().length > 0 && data.id.length <= 64
            ? data.id.trim()
            : client.id;

        // Evitar duplicados si el mismo cliente se reconecta antes de cerrar el socket anterior
        for (const [otherWs, otherClient] of this.clients.entries()) {
          if (otherClient !== client && otherClient.id === requestedId) {
            otherWs.terminate();
            this.clients.delete(otherWs);
          }
        }

        const prevRoom = client.joined ? client.room : null;
        client.id = requestedId;
        client.name = name;
        client.room = sanitizeRoom(data.room);
        client.joined = true;

        this.log(`+ ${client.name} conectado en #${client.room}`);

        this.send(client.ws, {
          v: PROTOCOL_VERSION,
          type: "welcome",
          id: client.id,
          room: client.room,
          peers: this.getPeersForRoom(client.room),
        });

        const activeMute = this.moderation.getActiveMute(client.id, client.room, client.name);
        if (activeMute) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "mute_status",
            mutedUntil: activeMute.mutedUntil,
            reason: activeMute.reason,
          });
        }

        if (prevRoom && prevRoom !== client.room) {
          this.broadcastPeers(prevRoom);
        }
        this.broadcastPeers(client.room);
        return;
      }

      case "update_profile": {
        if (!client.joined) return;
        const name = sanitizeName(data.name);
        if (!name) return;

        const prevRoom = client.room;
        const nextRoom = sanitizeRoom(data.room);
        client.name = name;
        client.room = nextRoom;

        if (prevRoom !== nextRoom) {
          this.broadcastPeers(prevRoom);
        }
        this.broadcastPeers(nextRoom);
        return;
      }

      case "buzz": {
        if (!client.joined) return;
        const toId = typeof data.toId === "string" ? data.toId : "";
        if (!toId || toId === client.id) return;

        const message = sanitizeMessage(data.message);
        const isBroadcast = toId === BROADCAST_TARGET_ID;

        const modResult = this.moderation.checkBuzz(client.id, client.room, client.name, {
          isBroadcast,
          message,
        });

        if (!modResult.allowed) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: modResult.code,
            message: modResult.message,
            mutedUntil: modResult.mutedUntil,
          });

          if (modResult.newlyMuted && modResult.mutedUntil) {
            this.notifyMutedClient(client, modResult.mutedUntil, modResult.reason ?? "Ban temporal");
            this.broadcastRoomNotice(client.room, {
              level: "warn",
              message: `🔇 ${client.name} recibio un ban temporal (${modResult.reason}). Solo puede recibir alertas.`,
              targetId: client.id,
            });
          }
          return;
        }

        const alertId =
          typeof data.alertId === "string" && data.alertId.trim()
            ? data.alertId.trim().slice(0, 64)
            : randomUUID();
        const timestamp = Date.now();

        if (isBroadcast) {
          const targets: ConnectedClient[] = [];
          for (const other of this.clients.values()) {
            if (other.joined && other.room === client.room && other.id !== client.id) {
              targets.push(other);
            }
          }

          if (targets.length === 0) {
            this.send(client.ws, {
              v: PROTOCOL_VERSION,
              type: "error",
              code: "PEER_OFFLINE",
              message: "No hay otros companeros conectados en esta sala.",
            });
            return;
          }

          for (const target of targets) {
            this.send(target.ws, {
              v: PROTOCOL_VERSION,
              type: "buzz",
              alertId,
              fromId: client.id,
              fromName: client.name,
              toId: target.id,
              room: client.room,
              message,
              broadcast: true,
              timestamp,
            });
          }
          return;
        }

        const target = this.findClientById(toId, client.room);
        if (!target) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: "PEER_OFFLINE",
            message: "Esa persona ya no esta conectada.",
          });
          return;
        }

        this.send(target.ws, {
          v: PROTOCOL_VERSION,
          type: "buzz",
          alertId,
          fromId: client.id,
          fromName: client.name,
          toId: target.id,
          room: client.room,
          message,
          timestamp,
        });
        return;
      }

      case "report_mute": {
        if (!client.joined) return;
        const targetId = typeof data.targetId === "string" ? data.targetId.trim() : "";
        if (!targetId || targetId === client.id) return;

        // Muted users cannot initiate vote bans against others
        const voterMute = this.moderation.getActiveMute(client.id, client.room, client.name);
        if (voterMute) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: "MUTED",
            message: "No podes votar mientras estas en ban temporal.",
            mutedUntil: voterMute.mutedUntil,
          });
          return;
        }

        const target = this.findClientById(targetId, client.room);
        if (!target) {
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: "PEER_OFFLINE",
            message: "Esa persona ya no esta conectada.",
          });
          return;
        }

        const existingTargetMute = this.moderation.getActiveMute(
          target.id,
          target.room,
          target.name
        );
        if (existingTargetMute) {
          const remSec = Math.max(1, Math.ceil((existingTargetMute.mutedUntil - Date.now()) / 1000));
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "room_notice",
            level: "info",
            message: `${target.name} ya esta baneado por ${formatDurationEs(remSec)}.`,
            targetId: target.id,
          });
          return;
        }

        const roomPeerCount = this.getPeersForRoom(client.room).length;
        const voteResult = this.moderation.registerReportVote(
          client.id,
          target.id,
          client.room,
          target.name,
          roomPeerCount
        );

        if (voteResult.banned && voteResult.mutedUntil) {
          const reason = voteResult.reason ?? "Ban temporal por mayoria de votos";
          this.log(`! ${target.name} baneado en #${client.room} por mayoria (${voteResult.votes}/${voteResult.required})`);
          this.notifyMutedClient(target, voteResult.mutedUntil, reason);
          this.broadcastRoomNotice(client.room, {
            level: "warn",
            message: `🔨 ${target.name} fue baneado por 5 min por mayoria (${voteResult.votes}/${voteResult.required}). Solo puede recibir alertas.`,
            targetId: target.id,
            votes: voteResult.votes,
            required: voteResult.required,
          });
        } else {
          this.broadcastRoomNotice(client.room, {
            level: "info",
            message: `🗳️ Voto para banear a ${target.name}: ${voteResult.votes}/${voteResult.required} necesarios (mitad + 1).`,
            targetId: target.id,
            votes: voteResult.votes,
            required: voteResult.required,
          });
        }
        return;
      }

      case "reply": {
        if (!client.joined) return;
        const activeMute = this.moderation.getActiveMute(client.id, client.room, client.name);
        if (activeMute) {
          const remSec = Math.max(1, Math.ceil((activeMute.mutedUntil - Date.now()) / 1000));
          this.send(client.ws, {
            v: PROTOCOL_VERSION,
            type: "error",
            code: "MUTED",
            message: `Estas en ban temporal (${formatDurationEs(remSec)}). Solo podes recibir alertas.`,
            mutedUntil: activeMute.mutedUntil,
          });
          return;
        }

        const toId = typeof data.toId === "string" ? data.toId : "";
        const alertId = typeof data.alertId === "string" ? data.alertId.slice(0, 64) : "";
        const text = sanitizeMessage(data.text) ?? "Ya voy!";
        if (!toId || !alertId) return;

        const target = this.findClientById(toId, client.room);
        if (!target) return;

        this.send(target.ws, {
          v: PROTOCOL_VERSION,
          type: "reply",
          alertId,
          fromId: client.id,
          fromName: client.name,
          toId: target.id,
          room: client.room,
          text,
          timestamp: Date.now(),
        });
        return;
      }
    }
  }

  private notifyMutedClient(target: ConnectedClient, mutedUntil: number, reason: string): void {
    this.send(target.ws, {
      v: PROTOCOL_VERSION,
      type: "mute_status",
      mutedUntil,
      reason,
    });
    this.broadcastPeers(target.room);

    const prevTimer = this.unmuteTimers.get(target.id);
    if (prevTimer) clearTimeout(prevTimer);

    const delayMs = Math.max(50, mutedUntil - Date.now() + 100);
    const timer = setTimeout(() => {
      this.unmuteTimers.delete(target.id);
      const current = this.findClientById(target.id, target.room);
      if (current) {
        this.send(current.ws, {
          v: PROTOCOL_VERSION,
          type: "mute_status",
          mutedUntil: 0,
          reason: "",
        });
      }
      this.broadcastPeers(target.room);
    }, delayMs);
    timer.unref();
    this.unmuteTimers.set(target.id, timer);
  }

  private broadcastRoomNotice(
    room: string,
    payload: { level: "info" | "warn"; message: string; targetId?: string; votes?: number; required?: number }
  ): void {
    const msg: ServerToClientMessage = {
      v: PROTOCOL_VERSION,
      type: "room_notice",
      level: payload.level,
      message: payload.message,
      targetId: payload.targetId,
      votes: payload.votes,
      required: payload.required,
    };
    for (const client of this.clients.values()) {
      if (client.joined && client.room === room) {
        this.send(client.ws, msg);
      }
    }
  }

  private findClientById(id: string, room: string): ConnectedClient | undefined {
    for (const client of this.clients.values()) {
      if (client.joined && client.id === id && client.room === room) {
        return client;
      }
    }
    return undefined;
  }

  private getPeersForRoom(room: string): Peer[] {
    const peers: Peer[] = [];
    const now = Date.now();
    for (const client of this.clients.values()) {
      if (client.joined && client.room === room) {
        const mute = this.moderation.getActiveMute(client.id, client.room, client.name, now);
        peers.push({
          id: client.id,
          name: client.name,
          room: client.room,
          lastSeen: client.lastSeen,
          ...(mute ? { mutedUntil: mute.mutedUntil } : {}),
        });
      }
    }
    peers.sort((a, b) => a.name.localeCompare(b.name));
    return peers;
  }

  private broadcastPeers(room: string): void {
    const peers = this.getPeersForRoom(room);
    const msg: ServerToClientMessage = {
      v: PROTOCOL_VERSION,
      type: "peers",
      room,
      peers,
    };
    for (const client of this.clients.values()) {
      if (client.joined && client.room === room) {
        this.send(client.ws, msg);
      }
    }
  }

  private send(ws: WebSocket, msg: ServerToClientMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }
}
