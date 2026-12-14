#!/usr/bin/env node
import { DEFAULT_SERVER_PORT } from "@damebola/shared";
import { DameBolaServer } from "./server";

function parseServerArgs(argv: string[]): { port: number; host: string; token: string } {
  let port = Number(process.env.DAMEBOLA_PORT || process.env.PORT || DEFAULT_SERVER_PORT);
  let host = process.env.DAMEBOLA_HOST || process.env.HOST || "0.0.0.0";
  let token = process.env.DAMEBOLA_TOKEN || "";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === "--port" || arg === "-p") && argv[i + 1]) {
      port = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
    } else if ((arg === "--host" || arg === "-h") && argv[i + 1]) {
      host = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if ((arg === "--token" || arg === "-t") && argv[i + 1]) {
      token = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--token=")) {
      token = arg.slice("--token=".length);
    } else if (arg === "--help") {
      console.log(`DameBola Server

Uso:
  damebola-server [--port 4567] [--host 0.0.0.0] [--token secreto]

Variables de entorno:
  DAMEBOLA_PORT / PORT   Puerto de escucha (default: ${DEFAULT_SERVER_PORT})
  DAMEBOLA_HOST / HOST   Interfaz de escucha (default: 0.0.0.0)
  DAMEBOLA_TOKEN         Token opcional para restringir acceso
`);
      process.exit(0);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Puerto invalido: ${port}`);
    process.exit(1);
  }

  return { port, host, token };
}

export { DameBolaServer } from "./server";

if (require.main === module) {
  const { port, host, token } = parseServerArgs(process.argv.slice(2));
  const extraBannedWords = (process.env.DAMEBOLA_BANNED_WORDS || "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  const muteDurationSec = Number(process.env.DAMEBOLA_MUTE_DURATION_SEC || 0);

  const server = new DameBolaServer({
    port,
    host,
    token,
    moderation: {
      extraBannedWords,
      ...(Number.isFinite(muteDurationSec) && muteDurationSec >= 10
        ? { reportBanDurationMs: muteDurationSec * 1000 }
        : {}),
    },
  });

  const shutdown = async () => {
    console.log("\n[damebola-server] Apagando servidor...");
    await server.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  server.start().catch((err) => {
    console.error("[damebola-server] Error al iniciar:", err);
    process.exit(1);
  });
}
