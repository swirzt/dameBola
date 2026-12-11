import {
  AlertPosition,
  AlertShape,
  ConnectionMode,
  isValidAlertShape,
  normalizeServerUrl,
  sanitizeName,
  sanitizeRoom,
} from "@damebola/shared";

export interface CliOverrides {
  name?: string;
  room?: string;
  mode?: ConnectionMode;
  serverUrl?: string;
  serverToken?: string;
  lanPort?: number;
  alertDurationMs?: number;
  alertPosition?: AlertPosition;
  alertShape?: AlertShape;
  buzzEnabled?: boolean;
  startMinimized?: boolean;
  showHelp?: boolean;
}

function readNextValue(argv: string[], idx: number): string | undefined {
  const val = argv[idx + 1];
  if (!val || val.startsWith("-")) return undefined;
  return val;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) return undefined;
  return num;
}

function parseAlertPosition(raw: string | undefined): AlertPosition | undefined {
  if (raw === "top-right" || raw === "center" || raw === "bottom-right") {
    return raw;
  }
  return undefined;
}

export function parseCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): CliOverrides {
  const result: CliOverrides = {};

  // 1. Environment variables (lower precedence than CLI flags)
  if (env.DAMEBOLA_NAME) {
    const name = sanitizeName(env.DAMEBOLA_NAME);
    if (name) result.name = name;
  }
  if (env.DAMEBOLA_ROOM) {
    result.room = sanitizeRoom(env.DAMEBOLA_ROOM);
  }
  if (env.DAMEBOLA_SERVER) {
    try {
      const url = normalizeServerUrl(env.DAMEBOLA_SERVER);
      if (url) {
        result.serverUrl = url;
        result.mode = "server";
      }
    } catch {
      // Ignore malformed env var
    }
  }
  if (env.DAMEBOLA_TOKEN) {
    result.serverToken = env.DAMEBOLA_TOKEN.trim();
  }
  if (env.DAMEBOLA_LAN_PORT) {
    const port = parsePositiveInt(env.DAMEBOLA_LAN_PORT);
    if (port && port <= 65535) result.lanPort = port;
  }
  if (env.DAMEBOLA_ALERT_DURATION) {
    const duration = parsePositiveInt(env.DAMEBOLA_ALERT_DURATION);
    if (duration && duration >= 1000 && duration <= 60_000) {
      result.alertDurationMs = duration;
    }
  }
  if (env.DAMEBOLA_ALERT_POSITION) {
    const pos = parseAlertPosition(env.DAMEBOLA_ALERT_POSITION);
    if (pos) result.alertPosition = pos;
  }

  // 2. CLI arguments (highest precedence)
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      result.showHelp = true;
      continue;
    }

    if (arg === "--lan") {
      result.mode = "lan";
      continue;
    }

    if (arg === "--minimized" || arg === "--background") {
      result.startMinimized = true;
      continue;
    }

    if (arg === "--buzz") {
      result.buzzEnabled = true;
      continue;
    }

    if (arg === "--no-buzz") {
      result.buzzEnabled = false;
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;
    const getVal = () => {
      if (inlineVal !== undefined) return inlineVal;
      const next = readNextValue(argv, i);
      if (next !== undefined) i += 1;
      return next;
    };

    switch (flag) {
      case "--server":
      case "-s": {
        const raw = getVal();
        if (raw) {
          try {
            const url = normalizeServerUrl(raw);
            if (url) {
              result.serverUrl = url;
              result.mode = "server";
            }
          } catch {
            // Keep previous value if invalid URL passed
          }
        }
        break;
      }

      case "--name":
      case "-n": {
        const raw = getVal();
        const name = sanitizeName(raw);
        if (name) result.name = name;
        break;
      }

      case "--room":
      case "-r": {
        const raw = getVal();
        if (raw) result.room = sanitizeRoom(raw);
        break;
      }

      case "--token":
      case "-t": {
        const raw = getVal();
        if (raw !== undefined) result.serverToken = raw.trim();
        break;
      }

      case "--lan-port": {
        const port = parsePositiveInt(getVal());
        if (port && port <= 65535) result.lanPort = port;
        break;
      }

      case "--alert-duration": {
        const duration = parsePositiveInt(getVal());
        if (duration && duration >= 1000 && duration <= 60_000) {
          result.alertDurationMs = duration;
        }
        break;
      }

      case "--alert-position": {
        const pos = parseAlertPosition(getVal());
        if (pos) result.alertPosition = pos;
        break;
      }

      case "--alert-shape":
      case "--shape": {
        const shape = getVal();
        if (isValidAlertShape(shape)) result.alertShape = shape;
        break;
      }
    }
  }

  return result;
}

export function getCliHelpText(): string {
  return `DameBola - Llama la atencion de tus companeros con auriculares

Uso:
  damebola [opciones]

Opciones:
  --server, -s <url>         URL del servidor DameBola (ej: wss://damebola.miempresa.com)
                             Si se omite, funciona automaticamente en red local (LAN)
  --lan                      Forzar modo LAN (ignora un servidor guardado)
  --name, -n <nombre>        Tu nombre visible para los demas
  --room, -r <sala>          Nombre de la sala / equipo (default: oficina)
  --token, -t <token>        Token opcional si el servidor requiere autenticacion
  --lan-port <puerto>        Puerto UDP para modo LAN (default: 45678)
  --alert-duration <ms>      Duracion del cuadrado rojo en ms (default: 5000)
  --alert-position <pos>     Posicion: top-right | center | bottom-right
  --minimized                Iniciar minimizado en la bandeja del sistema
  --help, -h                 Mostrar esta ayuda

Variables de entorno:
  DAMEBOLA_SERVER, DAMEBOLA_NAME, DAMEBOLA_ROOM, DAMEBOLA_TOKEN,
  DAMEBOLA_LAN_PORT, DAMEBOLA_ALERT_DURATION, DAMEBOLA_ALERT_POSITION
`;
}
