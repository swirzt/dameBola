import { EventEmitter } from "node:events";
import { BuzzAlert, BuzzReply, ConnectionStatus, Peer } from "@damebola/shared";

export interface TransportProfile {
  id: string;
  name: string;
  room: string;
}

export interface TransportEvents {
  peers: (peers: Peer[]) => void;
  buzz: (alert: BuzzAlert) => void;
  reply: (reply: BuzzReply) => void;
  status: (status: ConnectionStatus, detail?: string) => void;
  error: (message: string) => void;
}

export interface Transport extends EventEmitter {
  start(): Promise<void>;
  stop(): Promise<void>;
  updateProfile(profile: TransportProfile): void;
  sendBuzz(toId: string, message?: string): Promise<string>;
  sendReply(toId: string, alertId: string, text?: string): Promise<void>;
  getPeers(): Peer[];
  getStatus(): ConnectionStatus;

  on<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this;
  once<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this;
  off<K extends keyof TransportEvents>(event: K, listener: TransportEvents[K]): this;
  emit<K extends keyof TransportEvents>(
    event: K,
    ...args: Parameters<TransportEvents[K]>
  ): boolean;
}
