(() => {
  const STORAGE_KEY = "damebola.web.config.v1";
  const HISTORY_KEY = "damebola.web.history.v1";
  const MAX_HISTORY_ITEMS = 500;
  const BROADCAST_TARGET_ID = "*";
  const PROTOCOL_VERSION = 1;

  const COLOR_OPTIONS = [
    { hex: "#ff1e1e", name: "Rojo" },
    { hex: "#f97316", name: "Naranja" },
    { hex: "#eab308", name: "Amarillo" },
    { hex: "#22c55e", name: "Verde" },
    { hex: "#06b6d4", name: "Cian" },
    { hex: "#3b82f6", name: "Azul" },
    { hex: "#a855f7", name: "Violeta" },
    { hex: "#ec4899", name: "Rosa" },
  ];

  const SHAPE_SYMBOLS = {
    square: "■",
    circle: "●",
    star: "★",
    triangle: "▲",
    heart: "♥",
  };

  const DEFAULT_SAVED_MESSAGES = [
    "Conectate a Teams",
    "Mira Slack",
    "¿Tenes 2 min?",
    "Reunion ya",
    "Sale cafe ☕",
  ];

  const AVATAR_COLORS = [
    "#ef4444",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#06b6d4",
    "#3b82f6",
    "#8b5cf6",
    "#ec4899",
  ];

  function randomId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function sanitizeRoom(raw) {
    const cleaned = String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40);
    return cleaned || "oficina";
  }

  function sanitizeName(raw) {
    return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 40);
  }

  const urlParams = new URLSearchParams(window.location.search);
  const urlRoom = urlParams.get("room");
  const urlToken = urlParams.get("token");

  function loadStoredConfig() {
    let saved = {};
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) saved = JSON.parse(raw) || {};
    } catch {
      saved = {};
    }

    return {
      id: typeof saved.id === "string" && saved.id ? saved.id : randomId(),
      name: sanitizeName(saved.name || ""),
      room: sanitizeRoom(urlRoom || saved.room || "oficina"),
      token: typeof (urlToken ?? saved.token) === "string" ? String(urlToken ?? saved.token).trim() : "",
      alertShape: SHAPE_SYMBOLS[saved.alertShape] ? saved.alertShape : "square",
      alertColor: /^#[0-9a-fA-F]{6}$/.test(saved.alertColor || "") ? saved.alertColor : "#ff1e1e",
      alertDurationMs:
        typeof saved.alertDurationMs === "number" &&
        saved.alertDurationMs >= 1000 &&
        saved.alertDurationMs <= 30000
          ? saved.alertDurationMs
          : 5000,
      buzzEnabled: Boolean(saved.buzzEnabled),
      buzzSoundEnabled: saved.buzzSoundEnabled !== false,
      aggressiveAlert: Boolean(saved.aggressiveAlert),
      peerBadges: saved.peerBadges && typeof saved.peerBadges === "object" ? saved.peerBadges : {},
      savedMessages: Array.isArray(saved.savedMessages)
        ? saved.savedMessages
            .map((m) => String(m || "").replace(/\s+/g, " ").trim().slice(0, 160))
            .filter(Boolean)
            .slice(0, 25)
        : [...DEFAULT_SAVED_MESSAGES],
    };
  }

  function persistConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore quota/private mode errors
    }
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item) => item && typeof item.fromName === "string" && typeof item.timestamp === "number")
        .slice(0, MAX_HISTORY_ITEMS);
    } catch {
      return [];
    }
  }

  function persistHistory() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(historyItems.slice(0, MAX_HISTORY_ITEMS)));
    } catch {
      // ignore storage errors
    }
  }

  let config = loadStoredConfig();
  let historyItems = loadHistory();
  let historyRange = "today"; // "today" | "week" | "all"
  const expandedHistoryKeys = new Set();
  let serverRequiresToken = false;
  let peers = [];
  let alerts = [];
  let connectionStatus = "disconnected";
  let statusDetail = "Sin conectar";
  let activeView = null;
  let searchQuery = "";
  let selectedCfgColor = config.alertColor;
  let editingBadgePeer = null;
  let selectedBadgeColor = "";
  let messagingPeer = null;
  let activeOverlayAlert = null;
  let overlayTimer = null;
  let buzzBorderTimer = null;
  let toastTimer = null;
  let titleFlashTimer = null;
  let titleFlashToggle = false;
  let ws = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let pingTimer = null;
  let pipWindow = null;
  let pipAlertTimer = null;
  let mutedUntil = 0;
  let muteReason = "";
  let muteTickTimer = null;
  const cooldownMap = new Map();

  const els = {
    appShell: document.getElementById("app"),
    buzzBorder: document.getElementById("buzz-border"),
    favicon: document.getElementById("dynamic-favicon"),

    alertOverlay: document.getElementById("alert-overlay"),
    alertOverlayCard: document.getElementById("alert-overlay-card"),
    overlayBadge: document.getElementById("overlay-badge"),
    overlaySenderName: document.getElementById("overlay-sender-name"),
    overlayMessage: document.getElementById("overlay-message"),
    overlayShapeStage: document.getElementById("overlay-shape-stage"),
    btnOverlayReply: document.getElementById("btn-overlay-reply"),
    btnOverlayClose: document.getElementById("btn-overlay-close"),

    onboardingView: document.getElementById("onboarding-view"),
    mainView: document.getElementById("main-view"),
    historyView: document.getElementById("history-view"),
    settingsView: document.getElementById("settings-view"),

    obForm: document.getElementById("onboarding-form"),
    obName: document.getElementById("ob-name"),
    obRoom: document.getElementById("ob-room"),
    obTokenField: document.getElementById("ob-token-field"),
    obToken: document.getElementById("ob-token"),
    obError: document.getElementById("ob-error"),

    statusDot: document.getElementById("status-dot"),
    headerName: document.getElementById("header-name"),
    roomChip: document.getElementById("room-chip"),
    headerSubtitle: document.getElementById("header-subtitle"),
    btnPip: document.getElementById("btn-pip"),
    btnQuickBuzz: document.getElementById("btn-quick-buzz"),
    quickBuzzLabel: document.getElementById("quick-buzz-label"),
    btnHistory: document.getElementById("btn-history"),
    btnShareRoom: document.getElementById("btn-share-room"),
    btnSettings: document.getElementById("btn-settings"),

    btnHistoryBack: document.getElementById("btn-history-back"),
    historyRangeTabs: document.getElementById("history-range-tabs"),
    historySummary: document.getElementById("history-summary"),
    historyTotal: document.getElementById("history-total"),
    historyTopPerson: document.getElementById("history-top-person"),
    historyPeopleCount: document.getElementById("history-people-count"),
    historyList: document.getElementById("history-list"),
    historyEmpty: document.getElementById("history-empty"),
    btnClearHistory: document.getElementById("btn-clear-history"),

    notifBanner: document.getElementById("notif-banner"),
    notifInsecureBanner: document.getElementById("notif-insecure-banner"),
    btnEnableNotif: document.getElementById("btn-enable-notif"),
    notifStatusText: document.getElementById("notif-status-text"),
    muteBanner: document.getElementById("mute-banner"),
    muteCountdown: document.getElementById("mute-countdown"),
    muteReasonEl: document.getElementById("mute-reason"),

    alertsSection: document.getElementById("alerts-section"),
    alertsCount: document.getElementById("alerts-count"),
    alertsList: document.getElementById("alerts-list"),
    btnClearAlerts: document.getElementById("btn-clear-alerts"),

    peersCount: document.getElementById("peers-count"),
    peerSearch: document.getElementById("peer-search"),
    notifyAllBar: document.getElementById("notify-all-bar"),
    notifyAllLabel: document.getElementById("notify-all-label"),
    btnBuzzAll: document.getElementById("btn-buzz-all"),
    btnBuzzAllMsg: document.getElementById("btn-buzz-all-msg"),
    peersList: document.getElementById("peers-list"),
    peersEmpty: document.getElementById("peers-empty"),
    btnEmptyShare: document.getElementById("btn-empty-share"),
    btnTestFlash: document.getElementById("btn-test-flash"),

    btnSettingsBack: document.getElementById("btn-settings-back"),
    settingsForm: document.getElementById("settings-form"),
    cfgName: document.getElementById("cfg-name"),
    cfgRoom: document.getElementById("cfg-room"),
    cfgTokenField: document.getElementById("cfg-token-field"),
    cfgToken: document.getElementById("cfg-token"),
    cfgColorPicker: document.getElementById("cfg-color-picker"),
    cfgAlertSeconds: document.getElementById("cfg-alert-seconds"),
    cfgBuzzEnabled: document.getElementById("cfg-buzz-enabled"),
    cfgBuzzSound: document.getElementById("cfg-buzz-sound"),
    cfgBuzzSoundRow: document.getElementById("cfg-buzz-sound-row"),
    cfgAggressiveAlert: document.getElementById("cfg-aggressive-alert"),
    cfgError: document.getElementById("cfg-error"),
    btnCfgTest: document.getElementById("btn-cfg-test"),

    badgeModal: document.getElementById("badge-modal"),
    badgeForm: document.getElementById("badge-form"),
    badgeModalTitle: document.getElementById("badge-modal-title"),
    btnBadgeClose: document.getElementById("btn-badge-close"),
    badgeShape: document.getElementById("badge-shape"),
    badgeColorPicker: document.getElementById("badge-color-picker"),
    badgeLabel: document.getElementById("badge-label"),
    badgeEmojiPresets: document.getElementById("badge-emoji-presets"),
    btnBadgeClear: document.getElementById("btn-badge-clear"),
    btnBadgePreview: document.getElementById("btn-badge-preview"),

    messageModal: document.getElementById("message-modal"),
    messageForm: document.getElementById("message-form"),
    messageModalTitle: document.getElementById("message-modal-title"),
    btnMessageClose: document.getElementById("btn-message-close"),
    btnMessageCancel: document.getElementById("btn-message-cancel"),
    messageInput: document.getElementById("message-input"),
    messageSaveCheck: document.getElementById("message-save-check"),
    messagePresets: document.getElementById("message-presets"),

    toast: document.getElementById("toast"),
  };

  const overlayShapeNodes = {
    square: document.getElementById("ov-shape-square"),
    circle: document.getElementById("ov-shape-circle"),
    star: document.getElementById("ov-shape-star"),
    triangle: document.getElementById("ov-shape-triangle"),
    heart: document.getElementById("ov-shape-heart"),
  };

  function colorForString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  }

  function initialsForName(name) {
    const parts = String(name || "?").trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }

  function formatRelativeTime(timestamp) {
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 5) return "recien";
    if (diffSec < 60) return `hace ${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;
    return `hace ${Math.floor(mins / 60)}h`;
  }

  function isSelfMuted() {
    return mutedUntil > Date.now();
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function updateMuteUi() {
    const remaining = mutedUntil - Date.now();
    if (remaining > 0) {
      els.muteBanner.classList.remove("hidden");
      els.muteCountdown.textContent = formatCountdown(remaining);
      els.muteReasonEl.textContent = muteReason
        ? `${muteReason}. Podes recibir alertas pero no enviar hasta que termine el tiempo.`
        : "Podes recibir alertas pero no enviar hasta que termine el tiempo.";

      if (!muteTickTimer) {
        muteTickTimer = setInterval(() => {
          if (mutedUntil <= Date.now()) {
            mutedUntil = 0;
            muteReason = "";
            clearInterval(muteTickTimer);
            muteTickTimer = null;
            render();
            showToast("success", "Ban temporal finalizado. Ya podes volver a enviar.");
          } else {
            els.muteCountdown.textContent = formatCountdown(mutedUntil - Date.now());
          }
        }, 1000);
      }
    } else {
      mutedUntil = 0;
      muteReason = "";
      els.muteBanner.classList.add("hidden");
      if (muteTickTimer) {
        clearInterval(muteTickTimer);
        muteTickTimer = null;
      }
    }
  }

  function applyMuteStatus(until, reason) {
    mutedUntil = typeof until === "number" && until > Date.now() ? until : 0;
    muteReason = mutedUntil > 0 ? String(reason || "") : "";
    updateMuteUi();
    render();
  }

  function showToast(type, text) {
    els.toast.textContent = text;
    els.toast.className = `toast ${type}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.add("hidden");
    }, 3200);
  }

  function setVisibleView(view) {
    activeView = view;
    els.onboardingView.classList.toggle("hidden", view !== "onboarding");
    els.mainView.classList.toggle("hidden", view !== "main");
    els.historyView.classList.toggle("hidden", view !== "history");
    els.settingsView.classList.toggle("hidden", view !== "settings");
  }

  function getSelectedRadio(name, fallback) {
    const checked = document.querySelector(`input[name="${name}"]:checked`);
    return checked ? checked.value : fallback;
  }

  function setSelectedRadio(name, value) {
    const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (el) el.checked = true;
  }

  function renderColorPicker(container, selectedHex, includeAuto, onSelect) {
    container.innerHTML = "";
    if (includeAuto) {
      const autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.className = `color-swatch color-swatch-auto${!selectedHex ? " selected" : ""}`;
      autoBtn.textContent = "Default";
      autoBtn.addEventListener("click", () => {
        onSelect("");
        renderColorPicker(container, "", includeAuto, onSelect);
      });
      container.appendChild(autoBtn);
    }

    for (const opt of COLOR_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `color-swatch${selectedHex === opt.hex ? " selected" : ""}`;
      btn.style.background = opt.hex;
      btn.title = opt.name;
      btn.setAttribute("aria-label", opt.name);
      btn.addEventListener("click", () => {
        onSelect(opt.hex);
        renderColorPicker(container, opt.hex, includeAuto, onSelect);
      });
      container.appendChild(btn);
    }
  }

  // Generate dynamic Canvas PNG icon matching the alert shape & color (used for OS Notifications & Favicon)
  function createShapeIconDataUrl(shape, color, size = 192) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "/icon.svg";

    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.roundRect(0, 0, size, size, size * 0.2);
    ctx.fill();

    ctx.fillStyle = color || "#ff1e1e";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(4, size * 0.045);
    ctx.lineJoin = "round";

    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.34;

    ctx.beginPath();
    if (shape === "circle") {
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    } else if (shape === "star") {
      const spikes = 5;
      const outerR = r * 1.1;
      const innerR = r * 0.48;
      for (let i = 0; i < spikes * 2; i += 1) {
        const rad = i % 2 === 0 ? outerR : innerR;
        const angle = (Math.PI / spikes) * i - Math.PI / 2;
        const x = cx + Math.cos(angle) * rad;
        const y = cy + Math.sin(angle) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    } else if (shape === "triangle") {
      ctx.moveTo(cx, cy - r * 1.05);
      ctx.lineTo(cx + r * 1.08, cy + r * 0.9);
      ctx.lineTo(cx - r * 1.08, cy + r * 0.9);
      ctx.closePath();
    } else if (shape === "heart") {
      const s = size / 160;
      ctx.moveTo(80 * s, 134 * s);
      ctx.bezierCurveTo(76 * s, 130 * s, 22 * s, 96 * s, 22 * s, 58 * s);
      ctx.bezierCurveTo(22 * s, 36 * s, 38 * s, 22 * s, 56 * s, 22 * s);
      ctx.bezierCurveTo(68 * s, 22 * s, 76 * s, 29 * s, 80 * s, 38 * s);
      ctx.bezierCurveTo(84 * s, 29 * s, 92 * s, 22 * s, 104 * s, 22 * s);
      ctx.bezierCurveTo(122 * s, 22 * s, 138 * s, 36 * s, 138 * s, 58 * s);
      ctx.bezierCurveTo(138 * s, 96 * s, 84 * s, 130 * s, 80 * s, 134 * s);
      ctx.closePath();
    } else {
      const box = r * 1.85;
      ctx.roundRect(cx - box / 2, cy - box / 2, box, box, size * 0.1);
    }
    ctx.fill();
    ctx.stroke();

    return canvas.toDataURL("image/png");
  }

  function playBuzzSound() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const pulses = [
        { start: 0, dur: 0.18 },
        { start: 0.24, dur: 0.22 },
      ];

      for (const p of pulses) {
        const osc = ctx.createOscillator();
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        const gain = ctx.createGain();

        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(165, now + p.start);
        lfo.type = "sine";
        lfo.frequency.setValueAtTime(38, now + p.start);
        lfoGain.gain.setValueAtTime(28, now + p.start);

        lfo.connect(lfoGain);
        lfoGain.connect(osc.frequency);

        gain.gain.setValueAtTime(0.001, now + p.start);
        gain.gain.exponentialRampToValueAtTime(0.14, now + p.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + p.start + p.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + p.start);
        lfo.start(now + p.start);
        osc.stop(now + p.start + p.dur + 0.02);
        lfo.stop(now + p.start + p.dur + 0.02);
      }

      setTimeout(() => ctx.close().catch(() => {}), 800);
    } catch {
      // Ignore if audio blocked before first gesture
    }
  }

  // Tab title & favicon blinking for background awareness
  function stopTitleBlink() {
    if (titleFlashTimer) {
      clearInterval(titleFlashTimer);
      titleFlashTimer = null;
    }
    document.title = config.name ? `DameBola • #${config.room}` : "DameBola";
    els.favicon.href = "/icon.svg";
  }

  function startTitleBlink(senderName, shape, color, message, isReply = false) {
    stopTitleBlink();
    const alertIcon = createShapeIconDataUrl(shape, color, 64);
    titleFlashToggle = false;
    const iconPrefix = isReply ? "👋" : "🔴";
    const alertTitle = message
      ? `${iconPrefix} ${senderName}: ${message}`
      : isReply
        ? `👋 ${senderName}: Ya voy!`
        : `🔴 ${senderName} te pide bola!`;
    titleFlashTimer = setInterval(() => {
      titleFlashToggle = !titleFlashToggle;
      document.title = titleFlashToggle ? alertTitle : "DameBola";
      els.favicon.href = titleFlashToggle ? alertIcon : "/icon.svg";
    }, 650);
  }

  // Notification permission helpers
  function updateNotificationUi() {
    const supported = "Notification" in window;
    const isSecure = window.isSecureContext;

    if (!supported) {
      els.notifBanner.classList.add("hidden");
      els.notifInsecureBanner.classList.add("hidden");
      els.notifStatusText.textContent = "Notificaciones: no soportadas";
      return;
    }

    if (!isSecure) {
      els.notifBanner.classList.add("hidden");
      els.notifInsecureBanner.classList.remove("hidden");
      els.notifStatusText.textContent = "Notificaciones: requiere HTTPS";
      return;
    }

    els.notifInsecureBanner.classList.add("hidden");

    if (Notification.permission === "granted") {
      els.notifBanner.classList.add("hidden");
      els.notifStatusText.textContent = "Notificaciones: activadas ✓";
    } else if (Notification.permission === "denied") {
      els.notifBanner.classList.add("hidden");
      els.notifStatusText.textContent = "Notificaciones: bloqueadas en navegador";
    } else {
      els.notifBanner.classList.remove("hidden");
      els.notifStatusText.textContent = "Notificaciones: pendientes";
    }
  }

  async function requestNotificationPermission() {
    if (!("Notification" in window) || !window.isSecureContext) return;
    try {
      const perm = await Notification.requestPermission();
      updateNotificationUi();
      if (perm === "granted") {
        showToast("success", "Notificaciones activadas");
      }
    } catch {
      updateNotificationUi();
    }
  }

  function fireOsNotification(visual, alertObj) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;

    const prefix = visual.badgeLabel ? `${visual.badgeLabel} ` : "";
    const title = visual.isReply
      ? `👋 ${prefix}${visual.senderName} respondio`
      : visual.broadcast
        ? `📢 ${prefix}${visual.senderName} aviso a todos`
        : `${prefix}${visual.senderName} te solicita`;
    const body =
      visual.message || (visual.isReply ? "Ya voy!" : "Toca para abrir DameBola y responder.");
    const tag = visual.tag || (alertObj ? `damebola-${alertObj.id}` : `damebola-test-${Date.now()}`);

    const attachAndAutoClose = (notif) => {
      notif.onclick = () => {
        window.focus();
        notif.close();
      };
      setTimeout(() => notif.close(), Math.max(visual.durationMs, 8000));
    };

    // 1. Rich notification with dynamic shape icon (Chrome/Edge/Firefox)
    try {
      const iconUrl = createShapeIconDataUrl(visual.shape, visual.color, 192);
      const notif = new Notification(title, {
        body,
        icon: iconUrl,
        badge: iconUrl,
        tag,
        requireInteraction: true,
        silent: false,
      });
      attachAndAutoClose(notif);
      return;
    } catch {
      // Fallback for Safari/macOS or browsers rejecting data: URL icons / requireInteraction
    }

    // 2. Fallback with static icon URL
    try {
      const notif = new Notification(title, {
        body,
        icon: "/icon.svg",
        tag,
      });
      attachAndAutoClose(notif);
      return;
    } catch {
      // Final minimal fallback
    }

    // 3. Minimal Notification without optional fields
    try {
      const notif = new Notification(title, { body });
      attachAndAutoClose(notif);
    } catch {
      // Ignore if blocked by OS/browser
    }
  }

  // Document Picture-in-Picture (Always-on-top floating window in Chrome/Edge)
  function getShapeSvgMarkup(shape) {
    if (shape === "circle") {
      return '<circle class="shape-node" cx="80" cy="80" r="64" />';
    }
    if (shape === "star") {
      return '<polygon class="shape-node" points="80,10 100,56 150,60 112,93 124,143 80,117 36,143 48,93 10,60 60,56" stroke-linejoin="round" />';
    }
    if (shape === "triangle") {
      return '<polygon class="shape-node" points="80,14 148,138 12,138" stroke-linejoin="round" />';
    }
    if (shape === "heart") {
      return '<path class="shape-node" d="M80 142 C76 138 18 100 18 56 C18 32 36 16 56 16 C68 16 76 23 80 32 C84 23 92 16 104 16 C124 16 142 32 142 56 C142 100 84 138 80 142 Z" stroke-linejoin="round" />';
    }
    return '<rect class="shape-node" x="16" y="16" width="128" height="128" rx="22" ry="22" />';
  }

  function renderPipIdle() {
    if (!pipWindow || pipWindow.closed) return;
    const doc = pipWindow.document;
    const idleEl = doc.getElementById("pip-idle");
    const alertEl = doc.getElementById("pip-alert");
    const statusEl = doc.getElementById("pip-status");
    const countEl = doc.getElementById("pip-online");
    if (!idleEl || !alertEl) return;

    idleEl.style.display = "flex";
    alertEl.style.display = "none";
    doc.body.classList.remove("buzzing");
    if (statusEl) {
      statusEl.textContent = `#${config.room} • ${connectionStatus === "connected" ? "Online" : "Reconectando..."}`;
    }
    if (countEl) {
      countEl.textContent = `${peers.length} companero(s) online`;
    }
  }

  function renderPipAlert(visual, alertObj) {
    if (!pipWindow || pipWindow.closed) return;
    const doc = pipWindow.document;
    const idleEl = doc.getElementById("pip-idle");
    const alertEl = doc.getElementById("pip-alert");
    const nameEl = doc.getElementById("pip-name");
    const badgeEl = doc.getElementById("pip-badge");
    const msgEl = doc.getElementById("pip-message");
    const svgEl = doc.getElementById("pip-svg");
    const replyBtn = doc.getElementById("pip-reply");
    if (!idleEl || !alertEl || !svgEl) return;

    doc.documentElement.style.setProperty("--alert-color", visual.color);
    nameEl.textContent = visual.isReply
      ? `👋 ${visual.senderName}`
      : visual.broadcast
        ? `📢 ${visual.senderName} (a todos)`
        : visual.senderName;
    if (visual.badgeLabel) {
      badgeEl.textContent = visual.badgeLabel;
      badgeEl.style.display = "inline-flex";
    } else {
      badgeEl.style.display = "none";
    }
    if (msgEl) {
      if (visual.message) {
        msgEl.textContent = visual.message;
        msgEl.style.display = "block";
      } else {
        msgEl.textContent = "";
        msgEl.style.display = "none";
      }
    }
    svgEl.innerHTML = getShapeSvgMarkup(visual.shape);

    if (replyBtn) {
      replyBtn.style.display = alertObj && !isSelfMuted() ? "inline-flex" : "none";
      replyBtn.onclick = () => {
        if (alertObj) sendReply(alertObj.id, "Ya voy!");
        renderPipIdle();
      };
    }

    idleEl.style.display = "none";
    alertEl.style.display = "flex";

    doc.body.classList.remove("buzzing");
    void doc.body.offsetWidth;
    if (visual.buzz) {
      doc.body.classList.add("buzzing");
    }

    if (pipAlertTimer) clearTimeout(pipAlertTimer);
    pipAlertTimer = setTimeout(() => {
      renderPipIdle();
    }, visual.durationMs);
  }

  async function togglePipWindow() {
    if (!("documentPictureInPicture" in window)) return;

    if (pipWindow && !pipWindow.closed) {
      pipWindow.close();
      pipWindow = null;
      els.btnPip.classList.remove("active");
      return;
    }

    try {
      pipWindow = await window.documentPictureInPicture.requestWindow({
        width: 280,
        height: 290,
      });

      const doc = pipWindow.document;
      doc.title = "DameBola Flotante";
      doc.head.innerHTML = `
        <style>
          :root { --alert-color: #ff1e1e; }
          * { box-sizing: border-box; }
          html, body {
            margin: 0; padding: 0; width: 100%; height: 100%;
            background: #0f172a; color: #f8fafc;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            overflow: hidden;
          }
          body.buzzing { animation: pip-shake 700ms linear; box-shadow: inset 0 0 0 8px var(--alert-color); }
          @keyframes pip-shake {
            0%, 100% { transform: translate(0, 0); }
            15% { transform: translate(-8px, 6px); }
            30% { transform: translate(8px, -6px); }
            45% { transform: translate(-7px, -4px); }
            60% { transform: translate(7px, 4px); }
            80% { transform: translate(-3px, 2px); }
          }
          #pip-idle {
            height: 100%; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 8px;
            padding: 16px; text-align: center;
          }
          .dot { width: 14px; height: 14px; border-radius: 4px; background: #ef4444; box-shadow: 0 0 12px #ef4444; }
          .muted { font-size: 12px; color: #94a3b8; }
          #pip-alert {
            height: 100%; display: none; flex-direction: column;
            align-items: center; justify-content: center; gap: 10px; padding: 12px;
          }
          .banner {
            max-width: 245px; padding: 6px 14px; border-radius: 10px;
            background: #000; border: 3px solid #000;
            box-shadow: 0 0 0 1.5px rgba(255,255,255,0.45);
            color: #fff; font-size: 16px; font-weight: 800;
            display: inline-flex; align-items: center; gap: 6px;
          }
          .badge {
            padding: 1px 6px; border-radius: 5px; background: var(--alert-color);
            font-size: 13px; display: none;
          }
          .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .pip-msg {
            max-width: 250px; padding: 5px 10px; border-radius: 8px;
            background: rgba(15,23,42,0.95); border: 1.5px solid rgba(255,255,255,0.75);
            color: #fff; font-size: 13px; font-weight: 600; text-align: center;
            word-break: break-word; display: none;
          }
          svg {
            width: 122px; height: 122px; overflow: visible;
            filter: drop-shadow(0 0 16px var(--alert-color));
            animation: blink 460ms ease-in-out infinite;
          }
          .shape-node { fill: var(--alert-color); stroke: #fff; stroke-width: 7; }
          @keyframes blink {
            0%, 100% { opacity: 1; transform: scale(1); }
            50% { opacity: 0.14; transform: scale(0.93); }
          }
          button {
            border: 1px solid #334155; background: #1e293b; color: #fff;
            border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer;
          }
          button.primary { background: #ef4444; border-color: #ef4444; }
        </style>
      `;
      doc.body.innerHTML = `
        <div id="pip-idle">
          <div class="dot"></div>
          <strong>DameBola activo</strong>
          <div id="pip-status" class="muted"></div>
          <div id="pip-online" class="muted"></div>
          <button id="pip-focus">Abrir panel</button>
        </div>
        <div id="pip-alert">
          <div class="banner">
            <span id="pip-badge" class="badge"></span>
            <span id="pip-name" class="name"></span>
          </div>
          <div id="pip-message" class="pip-msg"></div>
          <svg id="pip-svg" viewBox="0 0 160 160"></svg>
          <div style="display:flex;gap:8px;">
            <button id="pip-reply" class="primary">Ya voy 👋</button>
            <button id="pip-open">Ver app</button>
          </div>
        </div>
      `;

      doc.getElementById("pip-focus").onclick = () => window.focus();
      doc.getElementById("pip-open").onclick = () => window.focus();

      pipWindow.addEventListener("pagehide", () => {
        pipWindow = null;
        els.btnPip.classList.remove("active");
      });

      els.btnPip.classList.add("active");
      renderPipIdle();
    } catch (err) {
      showToast("error", `No se pudo abrir la ventana flotante: ${err?.message || err}`);
    }
  }

  // Visual alert orchestration
  function resolveVisual(senderName, fromId, overrides) {
    const badge = fromId ? (config.peerBadges || {})[fromId] : null;
    const shape = overrides?.shape || badge?.shape || config.alertShape || "square";
    const color = overrides?.color || badge?.color || config.alertColor || "#ff1e1e";
    const badgeLabel = overrides?.badgeLabel !== undefined ? overrides.badgeLabel : badge?.label;
    const buzz = overrides?.buzz !== undefined ? overrides.buzz : config.buzzEnabled;
    const buzzSound = overrides?.buzzSound !== undefined ? overrides.buzzSound : buzz && config.buzzSoundEnabled;

    return {
      senderName: senderName || "Alguien",
      message: overrides?.message || "",
      broadcast: Boolean(overrides?.broadcast),
      isReply: Boolean(overrides?.isReply),
      tag: overrides?.tag || "",
      shape,
      color,
      badgeLabel: badgeLabel || "",
      durationMs: config.alertDurationMs || 5000,
      buzz,
      buzzSound,
    };
  }

  function hideAlertOverlay() {
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    activeOverlayAlert = null;
    els.alertOverlay.classList.add("hidden");
    els.alertOverlayCard.classList.remove("buzzing");
  }

  function triggerAlertVisuals(visual, alertObj, isTest = false) {
    activeOverlayAlert = alertObj || null;
    document.documentElement.style.setProperty("--alert-color", visual.color);

    els.overlaySenderName.textContent = visual.isReply
      ? `👋 ${visual.senderName}`
      : visual.broadcast
        ? `📢 ${visual.senderName} (a todos)`
        : visual.senderName;
    if (visual.badgeLabel) {
      els.overlayBadge.textContent = visual.badgeLabel;
      els.overlayBadge.classList.remove("hidden");
    } else {
      els.overlayBadge.classList.add("hidden");
    }

    if (visual.message) {
      els.overlayMessage.textContent = visual.message;
      els.overlayMessage.classList.remove("hidden");
    } else {
      els.overlayMessage.textContent = "";
      els.overlayMessage.classList.add("hidden");
    }

    for (const [key, node] of Object.entries(overlayShapeNodes)) {
      if (node) node.classList.toggle("hidden", key !== visual.shape);
    }

    els.btnOverlayReply.classList.toggle("hidden", !alertObj || isSelfMuted());

    els.alertOverlay.classList.remove("hidden");
    els.overlayShapeStage.classList.remove("flashing");
    els.alertOverlayCard.classList.remove("buzzing");
    void els.overlayShapeStage.offsetWidth;
    els.overlayShapeStage.classList.add("flashing");

    if (visual.buzz) {
      els.alertOverlayCard.classList.add("buzzing");
      els.appShell.classList.remove("shaking");
      void els.appShell.offsetWidth;
      els.appShell.classList.add("shaking");
      setTimeout(() => els.appShell.classList.remove("shaking"), 700);

      els.buzzBorder.classList.remove("hidden", "active");
      void els.buzzBorder.offsetWidth;
      els.buzzBorder.classList.add("active");
      if (buzzBorderTimer) clearTimeout(buzzBorderTimer);
      buzzBorderTimer = setTimeout(() => {
        els.buzzBorder.classList.add("hidden");
        els.buzzBorder.classList.remove("active");
      }, 860);

      if (visual.buzzSound) {
        playBuzzSound();
      }
    }

    if (overlayTimer) clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => {
      hideAlertOverlay();
    }, visual.durationMs);

    // Floating always-on-top window (Document PiP)
    renderPipAlert(visual, alertObj);

    // Native OS Notification (especially valuable when tab is in background)
    if (!isTest || document.hidden) {
      fireOsNotification(visual, alertObj);
    }

    if (!isTest && document.hidden) {
      startTitleBlink(visual.senderName, visual.shape, visual.color, visual.message, visual.isReply);
    }

    if (!isTest && config.aggressiveAlert && document.hidden) {
      setTimeout(() => {
        const prefix = visual.badgeLabel ? `${visual.badgeLabel} ` : "";
        const msgSuffix = visual.message ? `\n\n"${visual.message}"` : "";
        const actionText = visual.isReply ? "respondio" : "te solicita";
        window.alert(`DameBola: ${prefix}${visual.senderName} ${actionText}!${msgSuffix}`);
      }, 150);
    }
  }

  // WebSocket networking
  function buildWsUrl() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const base = `${proto}//${window.location.host}/`;
    if (config.token) {
      return `${base}?token=${encodeURIComponent(config.token)}`;
    }
    return base;
  }

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function disconnectWs() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (ws) {
      const old = ws;
      ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      old.onerror = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
  }

  function connectWs() {
    disconnectWs();
    if (!config.name) {
      connectionStatus = "disconnected";
      statusDetail = "Configura tu nombre";
      render();
      return;
    }

    connectionStatus = "connecting";
    statusDetail = "Conectando...";
    render();

    const socket = new WebSocket(buildWsUrl());
    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      reconnectAttempts = 0;
      connectionStatus = "connected";
      statusDetail = "Conectado";
      sendWs({
        v: PROTOCOL_VERSION,
        type: "join",
        id: config.id,
        name: config.name,
        room: config.room,
      });

      pingTimer = setInterval(() => {
        sendWs({ v: PROTOCOL_VERSION, type: "ping", timestamp: Date.now() });
      }, 25000);

      render();
    };

    socket.onmessage = (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "welcome" || msg.type === "peers") {
        peers = (Array.isArray(msg.peers) ? msg.peers : []).filter((p) => p.id !== config.id);
        render();
        renderPipIdle();
      } else if (msg.type === "buzz") {
        const cleanMsg =
          typeof msg.message === "string"
            ? msg.message.replace(/\s+/g, " ").trim().slice(0, 160)
            : "";
        const alertObj = {
          id: msg.alertId || randomId(),
          fromId: msg.fromId,
          fromName: msg.fromName || "Alguien",
          room: msg.room || config.room,
          message: cleanMsg,
          broadcast: Boolean(msg.broadcast),
          timestamp: msg.timestamp || Date.now(),
          read: !document.hidden,
          replied: false,
        };
        if (!alerts.some((a) => a.id === alertObj.id)) {
          alerts.unshift(alertObj);
          alerts = alerts.slice(0, 30);
        }
        if (!historyItems.some((h) => h.id === alertObj.id)) {
          historyItems.unshift({
            id: alertObj.id,
            fromId: alertObj.fromId,
            fromName: alertObj.fromName,
            message: alertObj.message || "",
            broadcast: alertObj.broadcast,
            room: alertObj.room,
            timestamp: alertObj.timestamp,
          });
          historyItems = historyItems.slice(0, MAX_HISTORY_ITEMS);
          persistHistory();
        }
        render();
        const visual = resolveVisual(alertObj.fromName, alertObj.fromId, {
          message: alertObj.message,
          broadcast: alertObj.broadcast,
        });
        triggerAlertVisuals(visual, alertObj, false);
      } else if (msg.type === "reply") {
        const replyText =
          typeof msg.text === "string" && msg.text.trim()
            ? msg.text.replace(/\s+/g, " ").trim().slice(0, 160)
            : "Ya voy!";
        const fromName = msg.fromName || "Alguien";
        showToast("success", `${fromName}: "${replyText}"`);
        const visual = resolveVisual(fromName, msg.fromId, {
          message: replyText,
          isReply: true,
          tag: `damebola-reply-${msg.alertId || Date.now()}`,
        });
        triggerAlertVisuals(visual, null, false);
      } else if (msg.type === "mute_status") {
        applyMuteStatus(msg.mutedUntil, msg.reason);
      } else if (msg.type === "room_notice") {
        showToast(msg.level === "warn" ? "error" : "info", msg.message || "");
      } else if (msg.type === "error") {
        showToast("error", msg.message || "Error del servidor");
        if (typeof msg.mutedUntil === "number" && msg.mutedUntil > Date.now()) {
          applyMuteStatus(msg.mutedUntil, msg.message);
        }
        if (msg.code === "UNAUTHORIZED") {
          serverRequiresToken = true;
          els.obTokenField.classList.remove("hidden");
          els.cfgTokenField.classList.remove("hidden");
          connectionStatus = "error";
          statusDetail = "Clave invalida o faltante";
          render();
        }
      }
    };

    socket.onclose = (event) => {
      if (ws !== socket) return;
      ws = null;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      peers = [];

      if (event.code === 4001) {
        connectionStatus = "error";
        statusDetail = "Clave invalida";
        render();
        return;
      }

      const delay = Math.min(15000, 1000 * Math.pow(2, reconnectAttempts));
      reconnectAttempts += 1;
      connectionStatus = "connecting";
      statusDetail = `Reconectando en ${Math.round(delay / 1000)}s...`;
      render();
      renderPipIdle();

      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, delay);
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      connectionStatus = "error";
      statusDetail = "Error de conexion";
      render();
    };
  }

  function sendBuzz(toId, message) {
    const cleanMsg =
      typeof message === "string" ? message.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    const payload = {
      v: PROTOCOL_VERSION,
      type: "buzz",
      alertId: randomId(),
      toId,
      timestamp: Date.now(),
    };
    if (cleanMsg) {
      payload.message = cleanMsg;
    }
    return sendWs(payload);
  }

  function sendReportVote(targetId) {
    return sendWs({
      v: PROTOCOL_VERSION,
      type: "report_mute",
      targetId,
    });
  }

  function sendReply(alertId, text = "Ya voy!") {
    if (isSelfMuted()) {
      showToast("error", "Estas en ban temporal (solo lectura)");
      return;
    }
    const target = alerts.find((a) => a.id === alertId);
    if (!target) return;
    target.replied = true;
    target.read = true;
    sendWs({
      v: PROTOCOL_VERSION,
      type: "reply",
      alertId: target.id,
      toId: target.fromId,
      text,
      timestamp: Date.now(),
    });
    render();
    showToast("success", `Le avisaste a ${target.fromName}`);
  }

  // Rendering
  function renderAlerts() {
    if (alerts.length === 0) {
      els.alertsSection.classList.add("hidden");
      return;
    }

    els.alertsSection.classList.remove("hidden");
    els.alertsCount.textContent = String(alerts.length);
    els.alertsList.innerHTML = "";
    const badges = config.peerBadges || {};

    for (const alert of alerts) {
      const li = document.createElement("li");
      li.className = "alert-item";

      const meta = document.createElement("div");
      meta.className = "alert-meta";

      const badge = badges[alert.fromId];
      const prefix = badge?.label ? `${badge.label} ` : "";

      const sender = document.createElement("span");
      sender.className = "alert-sender";
      sender.textContent = alert.broadcast
        ? `📢 ${prefix}${alert.fromName} aviso a todos`
        : `${prefix}${alert.fromName} te solicita`;

      const time = document.createElement("span");
      time.className = "alert-time";
      time.textContent = alert.replied
        ? `Respondido • ${formatRelativeTime(alert.timestamp)}`
        : formatRelativeTime(alert.timestamp);

      meta.appendChild(sender);

      if (alert.message) {
        const msgEl = document.createElement("span");
        msgEl.className = "alert-message";
        msgEl.textContent = alert.message;
        meta.appendChild(msgEl);
      }

      meta.appendChild(time);

      const actions = document.createElement("div");
      actions.className = "alert-actions";

      if (!alert.replied) {
        const replyBtn = document.createElement("button");
        replyBtn.className = "btn btn-secondary btn-small";
        replyBtn.textContent = "Ya voy";
        replyBtn.disabled = isSelfMuted();
        replyBtn.addEventListener("click", () => {
          sendReply(alert.id, "Ya voy!");
        });
        actions.appendChild(replyBtn);
      }

      const dismissBtn = document.createElement("button");
      dismissBtn.className = "icon-btn icon-btn-sm";
      dismissBtn.title = "Descartar";
      dismissBtn.textContent = "✕";
      dismissBtn.addEventListener("click", () => {
        alerts = alerts.filter((a) => a.id !== alert.id);
        render();
      });
      actions.appendChild(dismissBtn);

      li.appendChild(meta);
      li.appendChild(actions);
      els.alertsList.appendChild(li);
    }
  }

  function renderPeers() {
    els.peersCount.textContent = String(peers.length);
    els.peerSearch.classList.toggle("hidden", peers.length < 5);

    const selfMuted = isSelfMuted();
    const hasPeers = peers.length > 0;
    els.notifyAllBar.classList.toggle("hidden", !hasPeers);
    if (hasPeers) {
      els.notifyAllLabel.textContent =
        peers.length === 1 ? "1 companero online" : `Todos (${peers.length} online)`;
      const allCooldown = (cooldownMap.get(BROADCAST_TARGET_ID) || 0) > Date.now();
      els.btnBuzzAll.disabled = selfMuted || allCooldown;
      els.btnBuzzAllMsg.disabled = selfMuted || allCooldown;
      els.btnBuzzAll.classList.toggle("sent", !selfMuted && allCooldown);
      els.btnBuzzAll.textContent = selfMuted
        ? "Silenciado"
        : allCooldown
          ? "Enviado a todos ✓"
          : "Avisar a todos";
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = q ? peers.filter((p) => p.name.toLowerCase().includes(q)) : peers;

    els.peersList.innerHTML = "";

    if (filtered.length === 0) {
      els.peersEmpty.classList.remove("hidden");
      return;
    }

    els.peersEmpty.classList.add("hidden");
    const badges = config.peerBadges || {};

    for (const peer of filtered) {
      const badge = badges[peer.id];

      const li = document.createElement("li");
      li.className = "peer-item";

      const left = document.createElement("div");
      left.className = "peer-left";

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.style.background = badge?.color || colorForString(peer.id || peer.name);
      avatar.textContent = badge?.shape
        ? SHAPE_SYMBOLS[badge.shape] || initialsForName(peer.name)
        : initialsForName(peer.name);

      const info = document.createElement("div");
      info.className = "peer-info";

      const nameEl = document.createElement("span");
      nameEl.className = "peer-name";
      nameEl.textContent = peer.name;
      info.appendChild(nameEl);

      const todayCount = getTodayCountForPeer(peer.name);
      const peerIsMuted = typeof peer.mutedUntil === "number" && peer.mutedUntil > Date.now();
      if ((badge && (badge.label || badge.shape || badge.color)) || todayCount > 0 || peerIsMuted) {
        const metaRow = document.createElement("div");
        metaRow.style.display = "flex";
        metaRow.style.alignItems = "center";
        metaRow.style.gap = "6px";
        metaRow.style.flexWrap = "wrap";

        if (peerIsMuted) {
          const mutePill = document.createElement("span");
          mutePill.className = "peer-muted-pill";
          mutePill.textContent = "🔇 baneado";
          mutePill.title = "Solo lectura temporalmente";
          metaRow.appendChild(mutePill);
        }

        if (badge && (badge.label || badge.shape || badge.color)) {
          const pill = document.createElement("span");
          pill.className = "peer-badge-pill";
          const parts = [];
          if (badge.shape && SHAPE_SYMBOLS[badge.shape]) parts.push(SHAPE_SYMBOLS[badge.shape]);
          if (badge.label) parts.push(badge.label);
          else if (!badge.shape) parts.push("Color");
          pill.textContent = parts.join(" ");
          if (badge.color) pill.style.borderColor = badge.color;
          metaRow.appendChild(pill);
        }

        if (todayCount > 0) {
          const countEl = document.createElement("span");
          countEl.className = "peer-today-count";
          countEl.textContent = `🔔 ${todayCount} hoy`;
          countEl.title = `Te pidio bola ${todayCount} ${todayCount === 1 ? "vez" : "veces"} hoy`;
          metaRow.appendChild(countEl);
        }

        info.appendChild(metaRow);
      }

      left.appendChild(avatar);
      left.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "peer-actions";

      const badgeBtn = document.createElement("button");
      badgeBtn.className = "icon-btn icon-btn-sm";
      badgeBtn.title = "Asignar distintivo (figura, color o etiqueta)";
      badgeBtn.textContent = badge ? "★" : "🏷";
      if (badge?.color) {
        badgeBtn.style.color = badge.color;
        badgeBtn.style.borderColor = badge.color;
      }
      badgeBtn.addEventListener("click", () => openBadgeModal(peer));

      const inCooldown = (cooldownMap.get(peer.id) || 0) > Date.now();

      const voteBanBtn = document.createElement("button");
      voteBanBtn.className = "icon-btn icon-btn-sm icon-btn-warn";
      voteBanBtn.title = peerIsMuted
        ? `${peer.name} ya esta baneado temporalmente`
        : `Votar ban temporal de 5 min para ${peer.name} (mitad + 1)`;
      voteBanBtn.textContent = "🔨";
      voteBanBtn.disabled = selfMuted || peerIsMuted;
      voteBanBtn.addEventListener("click", () => {
        if (!window.confirm(`¿Votar para banear a ${peer.name} por 5 minutos (solo lectura)?`)) {
          return;
        }
        if (!sendReportVote(peer.id)) {
          showToast("error", "No estas conectado al servidor");
        }
      });

      const msgBtn = document.createElement("button");
      msgBtn.className = "icon-btn icon-btn-sm";
      msgBtn.title = "Enviar Dame bola con mensaje";
      msgBtn.textContent = "💬";
      msgBtn.disabled = selfMuted || inCooldown;
      msgBtn.addEventListener("click", () => openMessageModal(peer));

      const btn = document.createElement("button");
      btn.className = !selfMuted && inCooldown ? "btn btn-buzz sent" : "btn btn-buzz";
      btn.textContent = selfMuted ? "Silenciado" : inCooldown ? "Enviado ✓" : "Dame bola";
      btn.disabled = selfMuted || inCooldown;

      btn.addEventListener("click", () => {
        if (isSelfMuted()) {
          showToast("error", "Estas en ban temporal (solo lectura)");
          return;
        }
        if (!sendBuzz(peer.id)) {
          showToast("error", "No estas conectado al servidor");
          return;
        }
        cooldownMap.set(peer.id, Date.now() + 2500);
        btn.disabled = true;
        btn.classList.add("sent");
        btn.textContent = "Enviado ✓";
        showToast("success", `Alerta enviada a ${peer.name}`);
        setTimeout(() => renderPeers(), 2600);
      });

      actions.appendChild(badgeBtn);
      actions.appendChild(voteBanBtn);
      actions.appendChild(msgBtn);
      actions.appendChild(btn);

      li.appendChild(left);
      li.appendChild(actions);
      els.peersList.appendChild(li);
    }
  }

  const HISTORY_RANGE_META = {
    today: {
      clearButtonLabel: "Limpiar hoy",
      confirmText: "¿Seguro que queres borrar el historial de hoy?",
      toastText: "Historial de hoy limpiado",
    },
    week: {
      clearButtonLabel: "Limpiar 7 dias",
      confirmText: "¿Seguro que queres borrar el historial de los ultimos 7 dias?",
      toastText: "Historial de los ultimos 7 dias limpiado",
    },
    all: {
      clearButtonLabel: "Limpiar todo",
      confirmText: "¿Seguro que queres borrar todo el historial de notificaciones?",
      toastText: "Historial limpiado",
    },
  };

  function startOfTodayMs(nowMs = Date.now()) {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function getHistoryRangeCutoff(range, nowMs = Date.now()) {
    if (range === "today") {
      return startOfTodayMs(nowMs);
    }
    if (range === "week") {
      return nowMs - 7 * 24 * 60 * 60 * 1000;
    }
    return null;
  }

  function isInHistoryRange(item, range, cutoff) {
    if (range === "all" || cutoff === null) return true;
    return item.timestamp >= cutoff;
  }

  function getTodayCountForPeer(name) {
    const key = String(name || "").trim().toLowerCase();
    if (!key) return 0;
    const cutoff = startOfTodayMs();
    let count = 0;
    for (const item of historyItems) {
      if (item.timestamp >= cutoff && item.fromName.trim().toLowerCase() === key) {
        count += 1;
      }
    }
    return count;
  }

  function formatEventTimestamp(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (ts >= startOfTodayMs()) {
      return `hoy ${timeStr}`;
    }
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${timeStr}`;
  }

  function renderHistory() {
    const rangeMeta = HISTORY_RANGE_META[historyRange] || HISTORY_RANGE_META.all;
    const cutoff = getHistoryRangeCutoff(historyRange);
    const filtered = historyItems.filter((item) => isInHistoryRange(item, historyRange, cutoff));

    els.btnClearHistory.textContent = rangeMeta.clearButtonLabel;
    els.btnClearHistory.disabled = filtered.length === 0;
    const groupsMap = new Map();

    for (const item of filtered) {
      const key = item.fromName.trim().toLowerCase() || item.fromId || "alguien";
      let group = groupsMap.get(key);
      if (!group) {
        group = {
          key,
          fromId: item.fromId,
          name: item.fromName,
          events: [],
          lastTimestamp: item.timestamp,
        };
        groupsMap.set(key, group);
      }
      group.events.push(item);
      if (item.timestamp > group.lastTimestamp) {
        group.lastTimestamp = item.timestamp;
        group.name = item.fromName;
        if (item.fromId) group.fromId = item.fromId;
      }
    }

    const groups = Array.from(groupsMap.values()).sort(
      (a, b) => b.events.length - a.events.length || b.lastTimestamp - a.lastTimestamp
    );

    els.historyPeopleCount.textContent = String(groups.length);
    els.historyList.innerHTML = "";

    if (groups.length === 0) {
      els.historySummary.classList.add("hidden");
      els.historyEmpty.classList.remove("hidden");
      return;
    }

    els.historyEmpty.classList.add("hidden");
    els.historySummary.classList.remove("hidden");
    els.historyTotal.textContent = String(filtered.length);
    const leader = groups[0];
    els.historyTopPerson.textContent = `🏆 ${leader.name} (${leader.events.length})`;

    const maxCount = leader.events.length || 1;
    const badges = config.peerBadges || {};
    const medals = ["🥇", "🥈", "🥉"];

    groups.forEach((group, idx) => {
      const li = document.createElement("li");
      li.className = "history-person";

      const badge = group.fromId ? badges[group.fromId] : null;
      const isExpanded = expandedHistoryKeys.has(group.key);
      const barPct = Math.max(8, Math.round((group.events.length / maxCount) * 100));

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-person-btn";

      const row = document.createElement("div");
      row.className = "history-person-row";

      const left = document.createElement("div");
      left.className = "history-person-left";

      const rank = document.createElement("span");
      rank.className = "history-rank";
      rank.textContent = medals[idx] || `#${idx + 1}`;

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.style.width = "30px";
      avatar.style.height = "30px";
      avatar.style.fontSize = "12px";
      avatar.style.background = badge?.color || colorForString(group.fromId || group.name);
      avatar.textContent = badge?.shape
        ? SHAPE_SYMBOLS[badge.shape] || initialsForName(group.name)
        : initialsForName(group.name);

      const meta = document.createElement("div");
      meta.className = "history-person-meta";

      const nameEl = document.createElement("span");
      nameEl.className = "history-person-name";
      nameEl.textContent = badge?.label ? `${badge.label} ${group.name}` : group.name;

      const lastEl = document.createElement("span");
      lastEl.className = "history-person-last";
      lastEl.textContent = `Ultimo: ${formatRelativeTime(group.lastTimestamp)}`;

      meta.appendChild(nameEl);
      meta.appendChild(lastEl);

      left.appendChild(rank);
      left.appendChild(avatar);
      left.appendChild(meta);

      const countEl = document.createElement("span");
      countEl.className = "history-person-count";
      countEl.textContent = `${group.events.length} ${group.events.length === 1 ? "vez" : "veces"} ${isExpanded ? "▴" : "▾"}`;

      row.appendChild(left);
      row.appendChild(countEl);

      const track = document.createElement("div");
      track.className = "history-bar-track";
      const fill = document.createElement("div");
      fill.className = "history-bar-fill";
      fill.style.width = `${barPct}%`;
      if (badge?.color) fill.style.background = badge.color;
      track.appendChild(fill);

      btn.appendChild(row);
      btn.appendChild(track);

      btn.addEventListener("click", () => {
        if (expandedHistoryKeys.has(group.key)) {
          expandedHistoryKeys.delete(group.key);
        } else {
          expandedHistoryKeys.add(group.key);
        }
        renderHistory();
      });

      li.appendChild(btn);

      if (isExpanded) {
        const ul = document.createElement("ul");
        ul.className = "history-events";
        for (const ev of group.events.slice(0, 50)) {
          const itemLi = document.createElement("li");
          itemLi.className = "history-event-item";

          const msgSpan = document.createElement("span");
          msgSpan.className = ev.message ? "history-event-msg" : "history-event-msg muted";
          msgSpan.textContent = ev.message ? `"${ev.message}"` : "Dame bola (sin mensaje)";

          const timeSpan = document.createElement("span");
          timeSpan.className = "history-event-time";
          timeSpan.textContent = formatEventTimestamp(ev.timestamp);

          itemLi.appendChild(msgSpan);
          itemLi.appendChild(timeSpan);
          ul.appendChild(itemLi);
        }
        li.appendChild(ul);
      }

      els.historyList.appendChild(li);
    });
  }

  function render() {
    if (!config.name) {
      els.obRoom.value = config.room;
      els.obToken.value = config.token;
      els.obTokenField.classList.toggle("hidden", !serverRequiresToken && !config.token);
      setVisibleView("onboarding");
      return;
    }

    if (activeView !== "settings" && activeView !== "history") {
      setVisibleView("main");
    }

    els.headerName.textContent = config.name;
    els.roomChip.textContent = `#${config.room}`;
    els.headerSubtitle.textContent = `${statusDetail} • ${peers.length} online`;
    els.statusDot.className = `status-dot status-${connectionStatus}`;

    els.btnQuickBuzz.classList.toggle("active", Boolean(config.buzzEnabled));
    els.quickBuzzLabel.textContent = config.buzzEnabled ? "ON" : "OFF";

    els.btnPip.classList.toggle("hidden", !("documentPictureInPicture" in window));

    if (!titleFlashTimer) {
      document.title = `DameBola • #${config.room}`;
    }

    updateNotificationUi();
    updateMuteUi();
    renderAlerts();
    renderPeers();
    if (activeView === "history") {
      renderHistory();
    }
  }

  function syncBuzzSoundRow() {
    els.cfgBuzzSoundRow.classList.toggle("disabled", !els.cfgBuzzEnabled.checked);
  }

  function populateSettings() {
    els.cfgName.value = config.name;
    els.cfgRoom.value = config.room;
    els.cfgToken.value = config.token;
    els.cfgTokenField.classList.toggle("hidden", !serverRequiresToken && !config.token);
    setSelectedRadio("cfg-shape", config.alertShape);
    selectedCfgColor = config.alertColor;
    renderColorPicker(els.cfgColorPicker, selectedCfgColor, false, (hex) => {
      selectedCfgColor = hex;
    });
    els.cfgAlertSeconds.value = String(Math.round(config.alertDurationMs / 1000));
    els.cfgBuzzEnabled.checked = config.buzzEnabled;
    els.cfgBuzzSound.checked = config.buzzSoundEnabled;
    els.cfgAggressiveAlert.checked = config.aggressiveAlert;
    els.cfgError.classList.add("hidden");
    syncBuzzSoundRow();
  }

  function openBadgeModal(peer) {
    editingBadgePeer = peer;
    const existing = (config.peerBadges || {})[peer.id] || {};
    els.badgeModalTitle.textContent = `Distintivo de ${peer.name}`;
    els.badgeShape.value = existing.shape || "";
    els.badgeLabel.value = existing.label || "";
    selectedBadgeColor = existing.color || "";
    renderColorPicker(els.badgeColorPicker, selectedBadgeColor, true, (hex) => {
      selectedBadgeColor = hex;
    });
    els.badgeModal.classList.remove("hidden");
  }

  function closeBadgeModal() {
    editingBadgePeer = null;
    els.badgeModal.classList.add("hidden");
  }

  function renderSavedMessages() {
    els.messagePresets.innerHTML = "";
    const list = Array.isArray(config.savedMessages) ? config.savedMessages : [];

    if (list.length === 0) {
      const empty = document.createElement("span");
      empty.className = "modal-hint";
      empty.textContent = "Todavia no tenes mensajes guardados. Tilda la casilla de arriba al enviar uno.";
      els.messagePresets.appendChild(empty);
      return;
    }

    for (const msgText of list) {
      const wrap = document.createElement("span");
      wrap.className = "saved-msg-chip";

      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "saved-msg-btn";
      useBtn.textContent = msgText;
      useBtn.title = `Usar "${msgText}"`;
      useBtn.addEventListener("click", () => {
        els.messageInput.value = msgText;
        els.messageSaveCheck.checked = false;
        els.messageInput.focus();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "saved-msg-del";
      delBtn.title = "Borrar mensaje guardado";
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", () => {
        config.savedMessages = (config.savedMessages || []).filter((m) => m !== msgText);
        persistConfig();
        renderSavedMessages();
      });

      wrap.appendChild(useBtn);
      wrap.appendChild(delBtn);
      els.messagePresets.appendChild(wrap);
    }
  }

  function openMessageModal(peer) {
    messagingPeer = peer;
    els.messageModalTitle.textContent = `Mensaje para ${peer.name}`;
    els.messageInput.value = "";
    els.messageSaveCheck.checked = false;
    renderSavedMessages();
    els.messageModal.classList.remove("hidden");
    setTimeout(() => els.messageInput.focus(), 20);
  }

  function closeMessageModal() {
    messagingPeer = null;
    els.messageModal.classList.add("hidden");
  }

  async function copyRoomLink() {
    const url = new URL(window.location.href);
    url.searchParams.set("room", config.room);
    url.searchParams.delete("token");
    try {
      await navigator.clipboard.writeText(url.toString());
      showToast("success", `Link de #${config.room} copiado`);
    } catch {
      showToast("info", url.toString());
    }
  }

  // Event listeners
  els.obForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = sanitizeName(els.obName.value);
    if (!name) {
      els.obError.textContent = "Ingresa tu nombre para continuar.";
      els.obError.classList.remove("hidden");
      return;
    }
    els.obError.classList.add("hidden");
    config.name = name;
    config.room = sanitizeRoom(els.obRoom.value);
    config.token = els.obToken.value.trim();
    persistConfig();
    setVisibleView("main");
    connectWs();
    if ("Notification" in window && window.isSecureContext && Notification.permission === "default") {
      requestNotificationPermission();
    }
  });

  els.btnEnableNotif.addEventListener("click", requestNotificationPermission);
  els.btnPip.addEventListener("click", togglePipWindow);
  els.btnShareRoom.addEventListener("click", copyRoomLink);
  els.btnEmptyShare.addEventListener("click", copyRoomLink);

  els.btnQuickBuzz.addEventListener("click", () => {
    config.buzzEnabled = !config.buzzEnabled;
    persistConfig();
    render();
    showToast("info", config.buzzEnabled ? "Zumbido ACTIVADO" : "Zumbido desactivado");
  });

  els.btnHistory.addEventListener("click", () => {
    setVisibleView("history");
    renderHistory();
  });

  els.btnHistoryBack.addEventListener("click", () => {
    setVisibleView("main");
  });

  els.historyRangeTabs.addEventListener("click", (e) => {
    const tab = e.target.closest("button[data-range]");
    if (!tab) return;
    historyRange = tab.dataset.range;
    els.historyRangeTabs.querySelectorAll(".range-tab").forEach((b) => {
      b.classList.toggle("active", b === tab);
    });
    renderHistory();
  });

  els.btnClearHistory.addEventListener("click", () => {
    const range = historyRange;
    const cutoff = getHistoryRangeCutoff(range);
    const hasItemsInRange = historyItems.some((item) => isInHistoryRange(item, range, cutoff));
    if (!hasItemsInRange) return;
    const rangeMeta = HISTORY_RANGE_META[range] || HISTORY_RANGE_META.all;
    if (!window.confirm(rangeMeta.confirmText)) {
      return;
    }
    historyItems = historyItems.filter((item) => !isInHistoryRange(item, range, cutoff));
    expandedHistoryKeys.clear();
    persistHistory();
    renderHistory();
    renderPeers();
    showToast("info", rangeMeta.toastText);
  });

  els.btnSettings.addEventListener("click", () => {
    populateSettings();
    setVisibleView("settings");
  });

  els.btnSettingsBack.addEventListener("click", () => {
    setVisibleView("main");
  });

  els.cfgBuzzEnabled.addEventListener("change", syncBuzzSoundRow);

  els.btnClearAlerts.addEventListener("click", () => {
    alerts = [];
    render();
  });

  els.peerSearch.addEventListener("input", () => {
    searchQuery = els.peerSearch.value;
    renderPeers();
  });

  els.btnTestFlash.addEventListener("click", () => {
    const visual = resolveVisual(config.name || "Prueba");
    triggerAlertVisuals(visual, null, true);
    fireOsNotification(visual, null);
  });

  els.btnCfgTest.addEventListener("click", () => {
    const buzz = els.cfgBuzzEnabled.checked;
    const visual = resolveVisual(els.cfgName.value.trim() || "Companero", undefined, {
      shape: getSelectedRadio("cfg-shape", "square"),
      color: selectedCfgColor,
      buzz,
      buzzSound: buzz && els.cfgBuzzSound.checked,
    });
    triggerAlertVisuals(visual, null, true);
  });

  els.settingsForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = sanitizeName(els.cfgName.value);
    if (!name) {
      els.cfgError.textContent = "El nombre es obligatorio.";
      els.cfgError.classList.remove("hidden");
      return;
    }
    const prevRoom = config.room;
    const prevToken = config.token;

    config.name = name;
    config.room = sanitizeRoom(els.cfgRoom.value);
    config.token = els.cfgToken.value.trim();
    config.alertShape = getSelectedRadio("cfg-shape", "square");
    config.alertColor = selectedCfgColor;
    config.alertDurationMs = Math.max(1, Math.min(30, Number(els.cfgAlertSeconds.value) || 5)) * 1000;
    config.buzzEnabled = els.cfgBuzzEnabled.checked;
    config.buzzSoundEnabled = els.cfgBuzzSound.checked;
    config.aggressiveAlert = els.cfgAggressiveAlert.checked;

    persistConfig();
    setVisibleView("main");

    if (prevToken !== config.token || !ws || ws.readyState !== WebSocket.OPEN) {
      connectWs();
    } else if (prevRoom !== config.room || true) {
      sendWs({
        v: PROTOCOL_VERSION,
        type: "update_profile",
        name: config.name,
        room: config.room,
      });
    }

    render();
    showToast("success", "Ajustes guardados");
  });

  els.btnOverlayClose.addEventListener("click", hideAlertOverlay);
  els.alertOverlay.addEventListener("click", (e) => {
    if (e.target === els.alertOverlay) hideAlertOverlay();
  });
  els.btnOverlayReply.addEventListener("click", () => {
    if (activeOverlayAlert) {
      sendReply(activeOverlayAlert.id, "Ya voy!");
    }
    hideAlertOverlay();
  });

  // Badge modal
  els.btnBadgeClose.addEventListener("click", closeBadgeModal);
  els.badgeModal.addEventListener("click", (e) => {
    if (e.target === els.badgeModal) closeBadgeModal();
  });
  els.badgeEmojiPresets.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-emoji]");
    if (btn) els.badgeLabel.value = btn.dataset.emoji;
  });
  els.btnBadgePreview.addEventListener("click", () => {
    if (!editingBadgePeer) return;
    const visual = resolveVisual(editingBadgePeer.name, undefined, {
      shape: els.badgeShape.value || config.alertShape,
      color: selectedBadgeColor || config.alertColor,
      badgeLabel: els.badgeLabel.value.trim(),
    });
    triggerAlertVisuals(visual, null, true);
  });
  els.btnBadgeClear.addEventListener("click", () => {
    if (!editingBadgePeer) return;
    const peerName = editingBadgePeer.name;
    delete config.peerBadges[editingBadgePeer.id];
    persistConfig();
    closeBadgeModal();
    render();
    showToast("info", `Distintivo de ${peerName} eliminado`);
  });
  els.badgeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!editingBadgePeer) return;
    const peerName = editingBadgePeer.name;
    const badge = {};
    if (els.badgeShape.value) badge.shape = els.badgeShape.value;
    if (selectedBadgeColor) badge.color = selectedBadgeColor;
    const label = els.badgeLabel.value.trim().slice(0, 16);
    if (label) badge.label = label;

    if (Object.keys(badge).length > 0) {
      config.peerBadges[editingBadgePeer.id] = badge;
    } else {
      delete config.peerBadges[editingBadgePeer.id];
    }
    persistConfig();
    closeBadgeModal();
    render();
    showToast("success", `Distintivo de ${peerName} guardado`);
  });

  els.btnBuzzAll.addEventListener("click", () => {
    if (peers.length === 0) return;
    if (!sendBuzz(BROADCAST_TARGET_ID)) {
      showToast("error", "No estas conectado al servidor");
      return;
    }
    cooldownMap.set(BROADCAST_TARGET_ID, Date.now() + 3000);
    renderPeers();
    showToast(
      "success",
      `Alerta enviada a todos (${peers.length} ${peers.length === 1 ? "persona" : "personas"})`
    );
    setTimeout(() => renderPeers(), 3100);
  });

  els.btnBuzzAllMsg.addEventListener("click", () => {
    if (peers.length === 0) return;
    openMessageModal({
      id: BROADCAST_TARGET_ID,
      name: `TODOS (${peers.length} online)`,
      isBroadcast: true,
    });
  });

  // Message modal
  els.btnMessageClose.addEventListener("click", closeMessageModal);
  els.btnMessageCancel.addEventListener("click", closeMessageModal);
  els.messageModal.addEventListener("click", (e) => {
    if (e.target === els.messageModal) closeMessageModal();
  });
  els.messageForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!messagingPeer) return;
    const text = els.messageInput.value.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!text) return;

    const target = messagingPeer;
    if (!sendBuzz(target.id, text)) {
      showToast("error", "No estas conectado al servidor");
      return;
    }

    if (els.messageSaveCheck.checked) {
      const existing = Array.isArray(config.savedMessages) ? config.savedMessages : [];
      const deduped = existing.filter((m) => m.toLowerCase() !== text.toLowerCase());
      config.savedMessages = [text, ...deduped].slice(0, 25);
      persistConfig();
    }

    const cdMs = target.id === BROADCAST_TARGET_ID ? 3000 : 2200;
    cooldownMap.set(target.id, Date.now() + cdMs);
    closeMessageModal();
    renderPeers();
    showToast("success", `Enviado a ${target.name}: "${text}"`);
    setTimeout(() => renderPeers(), cdMs + 100);
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      stopTitleBlink();
      alerts = alerts.map((a) => ({ ...a, read: true }));
      renderAlerts();
    }
  });

  window.addEventListener("focus", () => {
    stopTitleBlink();
  });

  setInterval(() => {
    if (alerts.length > 0 && activeView === "main") {
      renderAlerts();
    }
  }, 10000);

  // Register PWA Service Worker
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // Query server capabilities (/api/config) and bootstrap
  fetch("/api/config")
    .then((r) => (r.ok ? r.json() : {}))
    .then((info) => {
      serverRequiresToken = Boolean(info && info.authRequired);
      render();
      if (config.name) {
        connectWs();
      }
    })
    .catch(() => {
      render();
      if (config.name) {
        connectWs();
      }
    });
})();
