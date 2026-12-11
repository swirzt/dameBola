# DameBola

Aplicación liviana y open-source para **Windows, macOS y Linux** pensada para resolver un problema clásico de oficina: tus compañeros están al lado tuyo, pero tienen auriculares y no te dan bola.

---

## ¿Cómo funciona?

1. **Corriendo en segundo plano**: abrís DameBola, ponés tu nombre y la dejás minimizada en la bandeja del sistema (system tray).
2. **Llamar la atención**: abrís el panel desde el ícono de la bandeja (o con `Ctrl+Shift+B` / `Cmd+Shift+B`), ves la lista de compañeros **online** y apretás **Dame bola**.
3. **Alerta visual personalizable**: a la otra persona le aparece una **figura intermitente** (cuadrado, círculo, estrella, triángulo o corazón) durante 5 segundos con **el nombre fijo arriba** (fondo/borde negro y letras blancas bien legibles), en el monitor donde está trabajando y sin robarle el foco del teclado.
4. **Zumbido de pantalla (opcional)**: si activás el toggle **Zumbido**, al recibir un pedido sacude la alerta, hace vibrar el borde de la pantalla y reproduce un zumbido corto.
5. **Distintivo por usuario**: podés tocar el ícono `🏷` al lado de cada compañero para asignarle una **figura, color o etiqueta/emoji específico** (ej. estrella violeta `👑`) cuando esa persona te pide bola.
6. **Responder rápido**: al hacer click sobre la alerta (o abrir la app desde la bandeja) podés tocar **Ya voy** para avisarle al instante.

---

## Dos modos de funcionamiento

- **Modo LAN (por defecto, cero configuración)**: usa descubrimiento automático por UDP broadcast en la red local. Todos los que estén en la misma Wi-Fi/oficina y misma sala (`oficina` por defecto) se ven automáticamente sin necesidad de servidor.
- **Modo Servidor (por parámetro o desde Ajustes)**: conectás la app a tu propio servidor WebSocket pasando `--server` (ideal para subredes distintas, VPNs o equipos híbridos). El repositorio incluye el servidor listo para auto-alojar con Node.js o Docker.

---

## Uso rápido por parámetros (CLI)

El servidor y las preferencias se pueden pasar directamente por parámetros al ejecutable (tienen prioridad sobre variables de entorno y sobre la configuración guardada):

```bash
# Modo LAN automático (default)
damebola --name "Nico"

# Conectado a tu propio servidor
damebola --server wss://damebola.miempresa.com --name "Nico" --room "oficina"

# Con token opcional e iniciando minimizado en la bandeja
damebola --server wss://damebola.miempresa.com --token "mi-clave" --name "Nico" --minimized
```

### Parámetros disponibles

| Parámetro | Variable de entorno | Descripción | Default |
| --- | --- | --- | --- |
| `--server, -s <url>` | `DAMEBOLA_SERVER` | URL del servidor (`ws://`, `wss://`, `http://` o `https://`) | _(modo LAN)_ |
| `--lan` | — | Fuerza modo LAN aunque haya un servidor guardado | `false` |
| `--name, -n <nombre>` | `DAMEBOLA_NAME` | Tu nombre visible para tus compañeros | _(se pide en UI)_ |
| `--room, -r <sala>` | `DAMEBOLA_ROOM` | Sala o equipo para aislar grupos | `oficina` |
| `--token, -t <token>` | `DAMEBOLA_TOKEN` | Token opcional si el servidor exige autenticación | _(vacío)_ |
| `--lan-port <puerto>` | `DAMEBOLA_LAN_PORT` | Puerto UDP para descubrimiento en red local | `45678` |
| `--alert-duration <ms>` | `DAMEBOLA_ALERT_DURATION` | Duración del cuadrado rojo en milisegundos | `5000` |
| `--alert-position <pos>` | `DAMEBOLA_ALERT_POSITION` | `top-right`, `center` o `bottom-right` | `top-right` |
| `--minimized` | — | Arranca oculto en la bandeja del sistema | `false` |

---

## Desarrollo local

Requisitos: **Node.js 20+** y **npm**.

```bash
# 1. Instalar dependencias
npm install

# (Solo si usás npm 11+ / Node 26 con bloqueo de install-scripts)
npm install-scripts approve electron

# 2. Compilar paquetes y generar íconos
npm run build
npm run generate-icons -w @damebola/desktop

# 3. Ejecutar la app de escritorio
npm run start:desktop

# O pasar parámetros al iniciar en desarrollo:
npm run start:desktop -- --server ws://localhost:4567 --name "Nico"
```

### Correr tests

```bash
npm test
```

---

## Levantar tu propio servidor (Self-Hosting)

Si querés ofrecer un servidor central para tu oficina o para la comunidad:

### Con Docker Compose (recomendado)

```bash
# Opcional: definir DAMEBOLA_TOKEN si querés restringir el acceso
DAMEBOLA_PORT=4567 docker compose up -d --build
```

### Con Node.js directo

```bash
npm run build
npm run start:server -- --port 4567
# Con token opcional:
npm run start:server -- --port 4567 --token "clave-secreta"
```

El servidor expone:
- WebSocket en `ws://<host>:4567` (recomendado poner detrás de Nginx / Caddy / Traefik con TLS para usar `wss://`).
- Healthcheck HTTP en `GET /health`.

---

## Generar ejecutables (Windows, macOS y Linux)

```bash
npm run dist:win     # .exe portable + instalador NSIS
npm run dist:mac     # .dmg (Apple Silicon y Intel)
npm run dist:linux   # .AppImage + .deb
```

También incluye un workflow en [`.github/workflows/release.yml`](.github/workflows/release.yml) que compila los ejecutables para los 3 sistemas operativos automáticamente al publicar un tag `v*` (por ejemplo `git tag v1.0.0 && git push --tags`).

---

## Arquitectura del proyecto

```text
packages/
├── shared/    # Protocolo, tipos y utilidades compartidas (LAN + Server)
├── server/    # Servidor WebSocket liviano con salas, heartbeat y /health
└── desktop/   # App Electron multiplataforma (Tray, Overlay rojo, UI, LAN UDP + WS)
tests/         # Tests unitarios e integración (LAN UDP + Server WebSocket)
```

## Licencia

MIT — ver [LICENSE](LICENSE).
