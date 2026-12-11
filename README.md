# DameBola

Aplicación web open-source y liviana (empaquetada en Docker) para resolver un problema clásico de oficina: tus compañeros están al lado tuyo, pero tienen auriculares y no te dan bola.

Funciona en **Windows, macOS, Linux y celular** directo desde el navegador, sin instalar ejecutables ni pelear con certificados.

---

## ¿Cómo funciona?

1. **Entrás por link**: abrís la URL de tu servidor (podés compartir salas directas con `?room=equipo`), ponés tu nombre y listo.
2. **Llamar la atención**: ves la lista de compañeros **online** en tiempo real y apretás **Dame bola**.
3. **Alertas que se notan de verdad**:
   - **Notificación nativa del sistema operativo** (`Web Notification API`, requiere HTTPS) encima de cualquier ventana, con ícono dinámico de la forma y color del distintivo de quien te llama.
   - **Ventanita flotante *always-on-top*** (*Document Picture-in-Picture* en Chrome/Edge): tocás **🪟 Flotante** y queda encima de VS Code, Excel o cualquier app.
   - **Figura intermitente con nombre fijo arriba**: cuadrado (`■`), círculo (`●`), estrella (`★`), triángulo (`▲`) o corazón (`♥`), con cartel fijo arriba (borde negro y letras blancas bien legibles).
   - **Zumbido de pantalla** (toggle rápido `📳 ON/OFF`): sacude la ventana/mini-ventana, hace vibrar el borde en rojo y reproduce un zumbido corto opcional.
   - **Distintivo por usuario**: botón `🏷` al lado de cada compañero para asignarle figura, color o emoji/etiqueta propia (`👑`, `🔥`, `☕`, etc.).
   - **Parpadeo del título/favicon** de la pestaña y switch opcional de **alerta agresiva (`alert()`)**.
   - **Instalable como PWA** desde Chrome/Edge.
4. **Responder rápido**: con un click en **Ya voy** le avisás al instante que ya le diste bola.

---

## Despliegue rápido con Docker (GHCR)

La imagen multi-arquitectura (`linux/amd64` y `linux/arm64`) se publica automáticamente en GitHub Container Registry:

```bash
docker run -d \
  --name damebola \
  --restart unless-stopped \
  -p 4567:4567 \
  ghcr.io/swirzt/damebola:latest
```

### Con Docker Compose

```yaml
services:
  damebola:
    image: ghcr.io/swirzt/damebola:latest
    container_name: damebola
    restart: unless-stopped
    ports:
      - "4567:4567"
    environment:
      - DAMEBOLA_PORT=4567
      # Opcional: exigir clave para conectarse
      # - DAMEBOLA_TOKEN=mi-clave-secreta
```

```bash
docker compose pull && docker compose up -d
```

> **Recomendado en producción**: poné el contenedor detrás de un reverse proxy con HTTPS y soporte WebSocket (Nginx, Caddy, Traefik o Cloudflare Tunnel) para que el navegador habilite las **Notificaciones nativas del SO** y la instalación como **PWA**.

### Variables de entorno

| Variable | Descripción | Default |
| --- | --- | --- |
| `DAMEBOLA_PORT` / `PORT` | Puerto HTTP + WebSocket | `4567` |
| `DAMEBOLA_HOST` / `HOST` | Interfaz de escucha | `0.0.0.0` |
| `DAMEBOLA_TOKEN` | Clave opcional para restringir acceso al servidor | _(abierto)_ |

### Endpoints

- `GET /` — Aplicación web + PWA
- `WS /` — WebSocket en tiempo real (mismo puerto)
- `GET /health` — Healthcheck JSON (`{ ok, clients, rooms, uptimeSeconds }`)
- `GET /api/config` — Metadata pública del servidor (`{ authRequired, defaultRoom }`)

---

## Desarrollo local

Requisitos: **Node.js 20+** y **npm**.

```bash
npm install
npm run build
npm run start:server
# Abrí http://localhost:4567 en tu navegador
```

### Correr tests

```bash
npm test
```

---

## Estructura del proyecto

```text
packages/
├── shared/    # Protocolo, tipos y validadores compartidos
├── server/    # Servidor HTTP + WebSocket y aplicación web (public/)
└── desktop/   # (Opcional / pausado) Cliente Electron
tests/         # Tests unitarios e integración (Web UI, WS server, protocolo)
```

## Licencia

MIT — ver [LICENSE](LICENSE).
