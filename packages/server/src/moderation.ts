export interface ModerationOptions {
  /** Minimum ms between normal buzzes from the same user (default 2500ms) */
  minBuzzIntervalMs?: number;
  /** Minimum ms between broadcast ("*") buzzes from the same user (default 20000ms) */
  minBroadcastIntervalMs?: number;
  /** Sliding window length in ms for spam burst detection (default 15000ms) */
  spamWindowMs?: number;
  /** Max buzz attempts allowed inside spamWindowMs before triggering spam ban (default 4) */
  maxBuzzesInWindow?: number;
  /** Escalating ban durations (ms) for spam strikes */
  spamBanDurationsMs?: number[];
  /** Escalating ban durations (ms) for profanity strikes */
  profanityBanDurationsMs?: number[];
  /** Ban duration (ms) when muted by majority vote (default 5 min) */
  reportBanDurationMs?: number;
  /** Enable built-in profanity filter (default true) */
  enableProfanityFilter?: boolean;
  /** Additional custom banned words/phrases */
  extraBannedWords?: string[];
}

export interface MuteRecord {
  mutedUntil: number;
  reason: string;
}

const DEFAULT_PROFANITY_WORDS = [
  // Espanol / rioplatense
  "boludo",
  "boluda",
  "pelotudo",
  "pelotuda",
  "forro",
  "forra",
  "idiota",
  "imbecil",
  "estupido",
  "estupida",
  "tarado",
  "tarada",
  "sorete",
  "conchudo",
  "conchuda",
  "cagon",
  "cagona",
  "puto",
  "puta",
  "putear",
  "mierda",
  "concha",
  "verga",
  "pija",
  "choto",
  "chota",
  "culiado",
  "culiada",
  "culiao",
  "gilipollas",
  "cabron",
  "pendejo",
  "pendeja",
  "maricon",
  "mogolico",
  "mogolica",
  "retrasado",
  "retrasada",
  "hdp",
  "hdrmp",
  "lpm",
  "lpqlp",
  "la concha",
  "hijo de puta",
  "hija de puta",
  "andate a cagar",
  "anda a cagar",
  "chupala",
  "chupame",
  // Ingles comunes
  "fuck",
  "fucking",
  "motherfucker",
  "bitch",
  "asshole",
  "bullshit",
  "dickhead",
  "bastard",
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalizes text for profanity detection:
 * - lowercases & removes diacritics (accents)
 * - decodes common leetspeak substitutions
 * - collapses 3+ repeated characters (e.g. "boludoooo" -> "boludo")
 */
export function normalizeForModeration(input: string): string {
  const noAccents = input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const deLeet = noAccents
    .replace(/[@4]/g, "a")
    .replace(/3/g, "e")
    .replace(/[1!|]/g, "i")
    .replace(/0/g, "o")
    .replace(/[$5]/g, "s")
    .replace(/7/g, "t");

  return deLeet
    .replace(/(.)\1{2,}/g, "$1")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class ProfanityDetector {
  private readonly patterns: RegExp[];

  constructor(extraWords: string[] = []) {
    const combined = new Set<string>();
    for (const word of [...DEFAULT_PROFANITY_WORDS, ...extraWords]) {
      const normalized = normalizeForModeration(word);
      if (normalized.length >= 2) {
        combined.add(normalized);
      }
    }

    this.patterns = Array.from(combined).map(
      (term) => new RegExp(`(?:^|\\s)${escapeRegex(term)}(?:$|\\s)`, "i")
    );
  }

  hasProfanity(text: string | undefined): boolean {
    if (!text) return false;
    const normalized = normalizeForModeration(text);
    if (!normalized) return false;
    // Also check collapsed double letters (e.g. "puutto" -> "puto")
    const collapsedDoubles = normalized.replace(/(.)\1+/g, "$1");

    for (const pattern of this.patterns) {
      if (pattern.test(normalized) || pattern.test(collapsedDoubles)) {
        return true;
      }
    }
    return false;
  }
}

interface UserSpamState {
  lastBuzzAt: number;
  lastBroadcastAt: number;
  recentAttempts: number[];
  cooldownViolations: number;
  spamStrikes: number;
  profanityStrikes: number;
}

export type BuzzCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      code: "MUTED" | "COOLDOWN" | "SPAM_BAN" | "PROFANITY_BAN";
      message: string;
      mutedUntil?: number;
      newlyMuted?: boolean;
      reason?: string;
    };

export interface ReportVoteResult {
  banned: boolean;
  alreadyVoted: boolean;
  votes: number;
  required: number;
  mutedUntil?: number;
  reason?: string;
}

export class ModerationManager {
  private readonly minBuzzIntervalMs: number;
  private readonly minBroadcastIntervalMs: number;
  private readonly spamWindowMs: number;
  private readonly maxBuzzesInWindow: number;
  private readonly spamBanDurationsMs: number[];
  private readonly profanityBanDurationsMs: number[];
  private readonly reportBanDurationMs: number;
  private readonly profanityDetector: ProfanityDetector | null;

  private readonly mutesByKey = new Map<string, MuteRecord>();
  private readonly spamStates = new Map<string, UserSpamState>();
  // targetKey -> Map<voterId, timestamp>
  private readonly reportVotes = new Map<string, Map<string, number>>();

  constructor(options: ModerationOptions = {}) {
    this.minBuzzIntervalMs = options.minBuzzIntervalMs ?? 2500;
    this.minBroadcastIntervalMs = options.minBroadcastIntervalMs ?? 20_000;
    this.spamWindowMs = options.spamWindowMs ?? 15_000;
    this.maxBuzzesInWindow = options.maxBuzzesInWindow ?? 4;
    this.spamBanDurationsMs = options.spamBanDurationsMs ?? [
      60_000, // 1 min
      3 * 60_000, // 3 min
      10 * 60_000, // 10 min
      30 * 60_000, // 30 min
    ];
    this.profanityBanDurationsMs = options.profanityBanDurationsMs ?? [
      3 * 60_000, // 3 min
      10 * 60_000, // 10 min
      30 * 60_000, // 30 min
    ];
    this.reportBanDurationMs = options.reportBanDurationMs ?? 5 * 60_000;
    this.profanityDetector =
      options.enableProfanityFilter === false
        ? null
        : new ProfanityDetector(options.extraBannedWords ?? []);
  }

  private keysFor(clientId: string, room: string, name: string): string[] {
    const keys = [`id:${clientId}`];
    const cleanName = name.trim().toLowerCase();
    if (cleanName) {
      keys.push(`name:${room}:${cleanName}`);
    }
    return keys;
  }

  private getSpamState(clientId: string): UserSpamState {
    let state = this.spamStates.get(clientId);
    if (!state) {
      state = {
        lastBuzzAt: 0,
        lastBroadcastAt: 0,
        recentAttempts: [],
        cooldownViolations: 0,
        spamStrikes: 0,
        profanityStrikes: 0,
      };
      this.spamStates.set(clientId, state);
    }
    return state;
  }

  getActiveMute(clientId: string, room: string, name: string, now = Date.now()): MuteRecord | null {
    let active: MuteRecord | null = null;
    for (const key of this.keysFor(clientId, room, name)) {
      const rec = this.mutesByKey.get(key);
      if (!rec) continue;
      if (rec.mutedUntil <= now) {
        this.mutesByKey.delete(key);
        continue;
      }
      if (!active || rec.mutedUntil > active.mutedUntil) {
        active = rec;
      }
    }
    return active;
  }

  applyMute(
    clientId: string,
    room: string,
    name: string,
    durationMs: number,
    reason: string,
    now = Date.now()
  ): MuteRecord {
    const existing = this.getActiveMute(clientId, room, name, now);
    const mutedUntil = Math.max(existing?.mutedUntil ?? 0, now + durationMs);
    const record: MuteRecord = { mutedUntil, reason };
    for (const key of this.keysFor(clientId, room, name)) {
      this.mutesByKey.set(key, record);
    }
    return record;
  }

  checkBuzz(
    clientId: string,
    room: string,
    name: string,
    options: { isBroadcast: boolean; message?: string; now?: number }
  ): BuzzCheckResult {
    const now = options.now ?? Date.now();

    // 1. Existing active temporary ban -> read-only mode
    const existingMute = this.getActiveMute(clientId, room, name, now);
    if (existingMute) {
      const remainingSec = Math.max(1, Math.ceil((existingMute.mutedUntil - now) / 1000));
      return {
        allowed: false,
        code: "MUTED",
        mutedUntil: existingMute.mutedUntil,
        reason: existingMute.reason,
        message: `Estas en ban temporal (${existingMute.reason}). Podes recibir alertas pero no enviar por ${formatDurationEs(remainingSec)}.`,
      };
    }

    const state = this.getSpamState(clientId);

    // 2. Profanity check -> immediate temporary ban & message blocked
    if (this.profanityDetector && this.profanityDetector.hasProfanity(options.message)) {
      const strikeIdx = Math.min(state.profanityStrikes, this.profanityBanDurationsMs.length - 1);
      const durationMs = this.profanityBanDurationsMs[strikeIdx];
      state.profanityStrikes += 1;
      const reason = "Lenguaje inapropiado detectado";
      const record = this.applyMute(clientId, room, name, durationMs, reason, now);
      return {
        allowed: false,
        code: "PROFANITY_BAN",
        mutedUntil: record.mutedUntil,
        newlyMuted: true,
        reason,
        message: `Mensaje bloqueado por lenguaje inapropiado. Ban temporal de ${formatDurationEs(Math.ceil(durationMs / 1000))} (solo lectura).`,
      };
    }

    // 3. Sliding window anti-spam check
    state.recentAttempts = state.recentAttempts.filter((ts) => now - ts < this.spamWindowMs);
    state.recentAttempts.push(now);

    if (state.recentAttempts.length > this.maxBuzzesInWindow) {
      const strikeIdx = Math.min(state.spamStrikes, this.spamBanDurationsMs.length - 1);
      const durationMs = this.spamBanDurationsMs[strikeIdx];
      state.spamStrikes += 1;
      state.recentAttempts = [];
      state.cooldownViolations = 0;
      const reason = "Antispam activado por demasiados envios";
      const record = this.applyMute(clientId, room, name, durationMs, reason, now);
      return {
        allowed: false,
        code: "SPAM_BAN",
        mutedUntil: record.mutedUntil,
        newlyMuted: true,
        reason,
        message: `Demasiados envios seguidos. Ban temporal de ${formatDurationEs(Math.ceil(durationMs / 1000))} (solo podes recibir alertas).`,
      };
    }

    // 4. Broadcast cooldown
    if (options.isBroadcast && now - state.lastBroadcastAt < this.minBroadcastIntervalMs) {
      const waitSec = Math.ceil((this.minBroadcastIntervalMs - (now - state.lastBroadcastAt)) / 1000);
      state.cooldownViolations += 1;
      return {
        allowed: false,
        code: "COOLDOWN",
        message: `Espera ${waitSec}s antes de volver a avisar a todos.`,
      };
    }

    // 5. Normal buzz cooldown (repeated violations trigger spam ban too)
    if (now - state.lastBuzzAt < this.minBuzzIntervalMs) {
      state.cooldownViolations += 1;
      if (state.cooldownViolations >= 3) {
        const strikeIdx = Math.min(state.spamStrikes, this.spamBanDurationsMs.length - 1);
        const durationMs = this.spamBanDurationsMs[strikeIdx];
        state.spamStrikes += 1;
        state.cooldownViolations = 0;
        state.recentAttempts = [];
        const reason = "Antispam por apretar demasiado seguido";
        const record = this.applyMute(clientId, room, name, durationMs, reason, now);
        return {
          allowed: false,
          code: "SPAM_BAN",
          mutedUntil: record.mutedUntil,
          newlyMuted: true,
          reason,
          message: `Aflojale al boton! Ban temporal de ${formatDurationEs(Math.ceil(durationMs / 1000))} (solo podes recibir).`,
        };
      }

      const waitSec = Math.max(1, Math.ceil((this.minBuzzIntervalMs - (now - state.lastBuzzAt)) / 1000));
      return {
        allowed: false,
        code: "COOLDOWN",
        message: `Espera ${waitSec}s antes de enviar otra alerta.`,
      };
    }

    // Allowed
    state.lastBuzzAt = now;
    if (options.isBroadcast) {
      state.lastBroadcastAt = now;
    }
    state.cooldownViolations = 0;
    return { allowed: true };
  }

  registerReportVote(
    voterId: string,
    targetId: string,
    room: string,
    targetName: string,
    roomPeerCount: number,
    now = Date.now()
  ): ReportVoteResult {
    // Majority rule: half + 1 of people in the room (capped by eligible voters = roomPeerCount - 1)
    const eligibleVoters = Math.max(1, roomPeerCount - 1);
    const required = Math.max(1, Math.min(eligibleVoters, Math.floor(roomPeerCount / 2) + 1));
    const voteKey = `${room}:${targetId}`;
    let voters = this.reportVotes.get(voteKey);
    if (!voters) {
      voters = new Map<string, number>();
      this.reportVotes.set(voteKey, voters);
    }

    // Prune stale votes older than 10 minutes
    for (const [id, ts] of voters.entries()) {
      if (now - ts > 10 * 60_000) {
        voters.delete(id);
      }
    }

    const alreadyVoted = voters.has(voterId);
    voters.set(voterId, now);
    const votes = voters.size;

    if (votes >= required) {
      this.reportVotes.delete(voteKey);
      const reason = "Ban temporal por reporte de la sala";
      const record = this.applyMute(targetId, room, targetName, this.reportBanDurationMs, reason, now);
      return {
        banned: true,
        alreadyVoted,
        votes,
        required,
        mutedUntil: record.mutedUntil,
        reason,
      };
    }

    return {
      banned: false,
      alreadyVoted,
      votes,
      required,
    };
  }
}

export function formatDurationEs(totalSeconds: number): string {
  const secs = Math.max(1, Math.floor(totalSeconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins} min`;
}
