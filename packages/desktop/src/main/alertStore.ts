import { BuzzAlert, BuzzReply, Peer } from "@damebola/shared";

export interface StoreSnapshot {
  peers: Peer[];
  alerts: BuzzAlert[];
  unreadCount: number;
  lastReply: BuzzReply | null;
}

export class AlertStore {
  private peers: Peer[] = [];
  private alerts: BuzzAlert[] = [];
  private lastReply: BuzzReply | null = null;
  private readonly maxAlerts: number;

  constructor(maxAlerts = 30) {
    this.maxAlerts = maxAlerts;
  }

  setPeers(peers: Peer[]): void {
    this.peers = [...peers].sort((a, b) => a.name.localeCompare(b.name));
  }

  addAlert(alert: BuzzAlert): void {
    // Avoid duplicates by alert id
    if (this.alerts.some((a) => a.id === alert.id)) return;
    this.alerts.unshift({ ...alert, read: false });
    if (this.alerts.length > this.maxAlerts) {
      this.alerts = this.alerts.slice(0, this.maxAlerts);
    }
  }

  markAllRead(): void {
    this.alerts = this.alerts.map((a) => ({ ...a, read: true }));
  }

  markReplied(alertId: string): BuzzAlert | undefined {
    let target: BuzzAlert | undefined;
    this.alerts = this.alerts.map((a) => {
      if (a.id === alertId) {
        target = { ...a, read: true, replied: true };
        return target;
      }
      return a;
    });
    return target;
  }

  dismissAlert(alertId: string): void {
    this.alerts = this.alerts.filter((a) => a.id !== alertId);
  }

  clearAlerts(): void {
    this.alerts = [];
  }

  setLastReply(reply: BuzzReply): void {
    this.lastReply = reply;
  }

  getUnreadCount(): number {
    return this.alerts.reduce((acc, a) => acc + (a.read ? 0 : 1), 0);
  }

  getSnapshot(): StoreSnapshot {
    return {
      peers: this.peers,
      alerts: this.alerts,
      unreadCount: this.getUnreadCount(),
      lastReply: this.lastReply,
    };
  }
}
