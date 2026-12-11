import dgram from "node:dgram";
import os from "node:os";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  BuzzAlert,
  BuzzReply,
  ConnectionStatus,
  DEFAULT_LAN_PORT,
  LAN_HEARTBEAT_INTERVAL_MS,
  LAN_PEER_TIMEOUT_MS,
  LanPacket,
  PROTOCOL_VERSION,
  Peer,
  isLanPacket,
  safeJsonParse,
  sanitizeMessage,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";
import { Transport, TransportProfile } from "./transport";

export interface LanTransportOptions {
  profile: TransportProfile;
  port?: number;
  bindAddress?: string;
  heartbeatIntervalMs?: number;
  peerTimeoutMs?: number;
  broadcastTargets?: Array<{ address: string; port?: number }>;
}

function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIp(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join(".");
}

export function getLanBroadcastAddresses(): string[] {
  const targets = new Set<string>(["255.255.255.255"]);
  const interfaces = os.networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal || !info.address || !info.netmask) {
        continue;
      }
      try {
        const ipNum = ipToInt(info.address);
        const maskNum = ipToInt(info.netmask);
        const broadcastNum = (ipNum | (~maskNum >>> 0)) >>> 0;
        targets.add(intToIp(broadcastNum));
      } catch {
        // Ignore malformed interface info
      }
    }
  }

  return Array.from(targets);
}

export class LanTransport extends EventEmitter implements Transport {
  private profile: TransportProfile;
  private readonly port: number;
  private readonly bindAddress: string;
  private readonly heartbeatIntervalMs: number;
  private readonly peerTimeoutMs: number;
  private readonly customBroadcastTargets?: Array<{ address: string; port?: number }>;

  private socket: dgram.Socket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private readonly peers = new Map<string, Peer>();
  private readonly seenAlertIds = new Map<string, number>();
  private status: ConnectionStatus = "disconnected";

  constructor(options: LanTransportOptions) {
    super();
    this.profile = {
      id: options.profile.id,
      name: sanitizeName(options.profile.name),
      room: sanitizeRoom(options.profile.room),
    };
    this.port = options.port ?? DEFAULT_LAN_PORT;
    this.bindAddress = options.bindAddress ?? "0.0.0.0";
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? LAN_HEARTBEAT_INTERVAL_MS;
    this.peerTimeoutMs = options.peerTimeoutMs ?? LAN_PEER_TIMEOUT_MS;
    this.customBroadcastTargets = options.broadcastTargets;
  }

  getBoundPort(): number {
    if (!this.socket) return this.port;
    try {
      return this.socket.address().port;
    } catch {
      return this.port;
    }
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  getPeers(): Peer[] {
    return Array.from(this.peers.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async start(): Promise<void> {
    if (this.socket) return;
    this.setStatus("connecting", "Iniciando descubrimiento LAN...");

    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.socket = socket;

    socket.on("message", (msg, rinfo) => {
      this.handlePacket(msg, rinfo);
    });

    socket.on("error", (err) => {
      this.setStatus("error", `Error UDP LAN: ${err.message}`);
      this.emit("error", `Error de red LAN: ${err.message}`);
    });

    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(this.port, this.bindAddress, () => {
        socket.off("error", reject);
        try {
          socket.setBroadcast(true);
        } catch {
          // Some restricted sandboxes disallow broadcast on loopback-only sockets
        }
        resolve();
      });
    });

    this.setStatus("connected", `LAN activa (UDP :${this.getBoundPort()})`);
    this.broadcastHello();

    this.heartbeatTimer = setInterval(() => {
      this.broadcastHello();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();

    this.pruneTimer = setInterval(() => {
      this.pruneStalePeers();
    }, Math.max(1000, Math.floor(this.peerTimeoutMs / 3)));
    this.pruneTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }

    if (this.socket) {
      await this.broadcastPacketAsync({
        app: "damebola",
        v: PROTOCOL_VERSION,
        type: "bye",
        id: this.profile.id,
        room: this.profile.room,
        timestamp: Date.now(),
      });

      const socketToClose = this.socket;
      this.socket = null;
      await new Promise<void>((resolve) => {
        try {
          socketToClose.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }

    this.peers.clear();
    this.emitPeers();
    this.setStatus("disconnected");
  }

  updateProfile(profile: TransportProfile): void {
    const prevRoom = this.profile.room;
    const nextRoom = sanitizeRoom(profile.room);

    if (this.socket && prevRoom !== nextRoom) {
      this.broadcastPacket({
        app: "damebola",
        v: PROTOCOL_VERSION,
        type: "bye",
        id: this.profile.id,
        room: prevRoom,
        timestamp: Date.now(),
      });
      this.peers.clear();
      this.emitPeers();
    }

    this.profile = {
      id: profile.id,
      name: sanitizeName(profile.name),
      room: nextRoom,
    };

    if (this.socket) {
      this.broadcastHello();
    }
  }

  async sendBuzz(toId: string, message?: string): Promise<string> {
    const alertId = randomUUID();
    const packet: LanPacket = {
      app: "damebola",
      v: PROTOCOL_VERSION,
      type: "buzz",
      alertId,
      fromId: this.profile.id,
      fromName: this.profile.name || "Alguien",
      toId,
      room: this.profile.room,
      message: sanitizeMessage(message),
      timestamp: Date.now(),
    };

    const peer = this.peers.get(toId);
    if (peer?.address && peer?.port) {
      this.sendPacketTo(packet, peer.address, peer.port);
    }
    // Also broadcast as fallback if peer changed IP or NAT/interface quirk
    this.broadcastPacket(packet);
    return alertId;
  }

  async sendReply(toId: string, alertId: string, text = "Ya voy!"): Promise<void> {
    const packet: LanPacket = {
      app: "damebola",
      v: PROTOCOL_VERSION,
      type: "reply",
      alertId,
      fromId: this.profile.id,
      fromName: this.profile.name || "Alguien",
      toId,
      room: this.profile.room,
      text: sanitizeMessage(text) ?? "Ya voy!",
      timestamp: Date.now(),
    };

    const peer = this.peers.get(toId);
    if (peer?.address && peer?.port) {
      this.sendPacketTo(packet, peer.address, peer.port);
    }
    this.broadcastPacket(packet);
  }

  private handlePacket(raw: Buffer, rinfo: dgram.RemoteInfo): void {
    const parsed = safeJsonParse(raw);
    if (!isLanPacket(parsed)) return;
    if (sanitizeRoom(parsed.room) !== this.profile.room) return;

    switch (parsed.type) {
      case "hello": {
        if (parsed.id === this.profile.id) return;
        const cleanName = sanitizeName(parsed.name);
        if (!cleanName) return;

        const existing = this.peers.get(parsed.id);
        const changed =
          !existing ||
          existing.name !== cleanName ||
          existing.address !== rinfo.address ||
          existing.port !== rinfo.port;

        this.peers.set(parsed.id, {
          id: parsed.id,
          name: cleanName,
          room: this.profile.room,
          lastSeen: Date.now(),
          address: rinfo.address,
          port: rinfo.port,
        });

        if (changed) {
          this.emitPeers();
        }
        return;
      }

      case "bye": {
        if (parsed.id === this.profile.id) return;
        if (this.peers.delete(parsed.id)) {
          this.emitPeers();
        }
        return;
      }

      case "buzz": {
        if (parsed.fromId === this.profile.id) return;
        if (parsed.toId !== this.profile.id) return;
        if (this.isDuplicateAlert(parsed.alertId)) return;

        const alert: BuzzAlert = {
          id: parsed.alertId,
          fromId: parsed.fromId,
          fromName: sanitizeName(parsed.fromName) || "Alguien",
          toId: parsed.toId,
          room: this.profile.room,
          timestamp: Date.now(),
          message: sanitizeMessage(parsed.message),
          read: false,
        };
        this.emit("buzz", alert);
        return;
      }

      case "reply": {
        if (parsed.fromId === this.profile.id) return;
        if (parsed.toId !== this.profile.id) return;
        const dedupeKey = `reply:${parsed.alertId}:${parsed.fromId}`;
        if (this.isDuplicateAlert(dedupeKey)) return;

        const reply: BuzzReply = {
          alertId: parsed.alertId,
          fromId: parsed.fromId,
          fromName: sanitizeName(parsed.fromName) || "Alguien",
          toId: parsed.toId,
          room: this.profile.room,
          timestamp: Date.now(),
          text: sanitizeMessage(parsed.text) ?? "Ya voy!",
        };
        this.emit("reply", reply);
        return;
      }
    }
  }

  private isDuplicateAlert(key: string): boolean {
    const now = Date.now();
    // Cleanup old dedupe keys
    for (const [k, ts] of this.seenAlertIds.entries()) {
      if (now - ts > 30_000) {
        this.seenAlertIds.delete(k);
      }
    }
    if (this.seenAlertIds.has(key)) {
      return true;
    }
    this.seenAlertIds.set(key, now);
    return false;
  }

  private broadcastHello(): void {
    if (!this.profile.name) return;
    this.broadcastPacket({
      app: "damebola",
      v: PROTOCOL_VERSION,
      type: "hello",
      id: this.profile.id,
      name: this.profile.name,
      room: this.profile.room,
      timestamp: Date.now(),
    });
  }

  private broadcastPacket(packet: LanPacket): void {
    void this.broadcastPacketAsync(packet);
  }

  private async broadcastPacketAsync(packet: LanPacket): Promise<void> {
    if (!this.socket) return;
    const targets = this.customBroadcastTargets
      ? this.customBroadcastTargets.map((t) => ({
          address: t.address,
          port: t.port ?? this.port,
        }))
      : getLanBroadcastAddresses().map((address) => ({
          address,
          port: this.port,
        }));

    await Promise.all(
      targets.map((target) => this.sendPacketToAsync(packet, target.address, target.port))
    );
  }

  private sendPacketTo(packet: LanPacket, address: string, port: number): void {
    void this.sendPacketToAsync(packet, address, port);
  }

  private sendPacketToAsync(packet: LanPacket, address: string, port: number): Promise<void> {
    return new Promise((resolve) => {
      if (!this.socket) {
        resolve();
        return;
      }
      const payload = Buffer.from(JSON.stringify(packet), "utf8");
      this.socket.send(payload, 0, payload.length, port, address, () => {
        // Ignore individual interface send errors (e.g., unreachable VPN interface)
        resolve();
      });
    });
  }

  private pruneStalePeers(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of this.peers.entries()) {
      if (now - peer.lastSeen > this.peerTimeoutMs) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emitPeers();
    }
  }

  private emitPeers(): void {
    this.emit("peers", this.getPeers());
  }

  private setStatus(status: ConnectionStatus, detail?: string): void {
    this.status = status;
    this.emit("status", status, detail);
  }
}
