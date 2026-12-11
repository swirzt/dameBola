(() => {
  const api = window.dameBola;

  let currentState = null;
  let activeView = "main"; // "onboarding" | "main" | "settings"
  let searchQuery = "";
  const cooldownMap = new Map();
  let toastTimer = null;

  const els = {
    onboardingView: document.getElementById("onboarding-view"),
    mainView: document.getElementById("main-view"),
    settingsView: document.getElementById("settings-view"),

    obForm: document.getElementById("onboarding-form"),
    obName: document.getElementById("ob-name"),
    obRoom: document.getElementById("ob-room"),
    obServerFields: document.getElementById("ob-server-fields"),
    obServerUrl: document.getElementById("ob-server-url"),
    obServerToken: document.getElementById("ob-server-token"),
    obError: document.getElementById("ob-error"),

    statusDot: document.getElementById("status-dot"),
    headerName: document.getElementById("header-name"),
    headerSubtitle: document.getElementById("header-subtitle"),
    btnSettings: document.getElementById("btn-settings"),
    btnHide: document.getElementById("btn-hide"),

    alertsSection: document.getElementById("alerts-section"),
    alertsCount: document.getElementById("alerts-count"),
    alertsList: document.getElementById("alerts-list"),
    btnClearAlerts: document.getElementById("btn-clear-alerts"),

    peersCount: document.getElementById("peers-count"),
    peerSearch: document.getElementById("peer-search"),
    peersList: document.getElementById("peers-list"),
    peersEmpty: document.getElementById("peers-empty"),
    emptyHint: document.getElementById("empty-hint"),
    shortcutLabel: document.getElementById("shortcut-label"),
    btnTestFlash: document.getElementById("btn-test-flash"),

    btnSettingsBack: document.getElementById("btn-settings-back"),
    settingsForm: document.getElementById("settings-form"),
    cfgName: document.getElementById("cfg-name"),
    cfgRoom: document.getElementById("cfg-room"),
    cfgServerFields: document.getElementById("cfg-server-fields"),
    cfgLanFields: document.getElementById("cfg-lan-fields"),
    cfgServerUrl: document.getElementById("cfg-server-url"),
    cfgServerToken: document.getElementById("cfg-server-token"),
    cfgLanPort: document.getElementById("cfg-lan-port"),
    cfgAlertPosition: document.getElementById("cfg-alert-position"),
    cfgAlertSeconds: document.getElementById("cfg-alert-seconds"),
    cfgError: document.getElementById("cfg-error"),
    btnCfgTest: document.getElementById("btn-cfg-test"),
    btnQuit: document.getElementById("btn-quit"),

    toast: document.getElementById("toast"),
  };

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

  function colorForString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) {
      hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
  }

  function initialsForName(name) {
    const parts = String(name || "?").trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }

  function formatRelativeTime(timestamp) {
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 5) return "recien";
    if (diffSec < 60) return `hace ${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `hace ${mins} min`;
    const hours = Math.floor(mins / 60);
    return `hace ${hours}h`;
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
    els.settingsView.classList.toggle("hidden", view !== "settings");
  }

  function getSelectedRadio(name) {
    const checked = document.querySelector(`input[name="${name}"]:checked`);
    return checked ? checked.value : "lan";
  }

  function setSelectedRadio(name, value) {
    const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (el) el.checked = true;
  }

  function syncOnboardingModeVisibility() {
    const mode = getSelectedRadio("ob-mode");
    els.obServerFields.classList.toggle("hidden", mode !== "server");
  }

  function syncSettingsModeVisibility() {
    const mode = getSelectedRadio("cfg-mode");
    els.cfgServerFields.classList.toggle("hidden", mode !== "server");
    els.cfgLanFields.classList.toggle("hidden", mode === "server");
  }

  function populateSettingsForm(cfg) {
    els.cfgName.value = cfg.name || "";
    els.cfgRoom.value = cfg.room || "oficina";
    setSelectedRadio("cfg-mode", cfg.mode || "lan");
    els.cfgServerUrl.value = cfg.serverUrl || "";
    els.cfgServerToken.value = cfg.serverToken || "";
    els.cfgLanPort.value = String(cfg.lanPort || 45678);
    els.cfgAlertPosition.value = cfg.alertPosition || "top-right";
    els.cfgAlertSeconds.value = String(Math.round((cfg.alertDurationMs || 5000) / 1000));
    els.cfgError.classList.add("hidden");
    syncSettingsModeVisibility();
  }

  function renderAlerts(alerts) {
    if (!alerts || alerts.length === 0) {
      els.alertsSection.classList.add("hidden");
      return;
    }

    els.alertsSection.classList.remove("hidden");
    els.alertsCount.textContent = String(alerts.length);
    els.alertsList.innerHTML = "";

    for (const alert of alerts) {
      const li = document.createElement("li");
      li.className = "alert-item";

      const meta = document.createElement("div");
      meta.className = "alert-meta";

      const sender = document.createElement("span");
      sender.className = "alert-sender";
      sender.textContent = `${alert.fromName} te solicita`;

      const time = document.createElement("span");
      time.className = "alert-time";
      time.textContent = alert.replied
        ? `Respondido • ${formatRelativeTime(alert.timestamp)}`
        : formatRelativeTime(alert.timestamp);

      meta.appendChild(sender);
      meta.appendChild(time);

      const actions = document.createElement("div");
      actions.className = "alert-actions";

      if (!alert.replied) {
        const replyBtn = document.createElement("button");
        replyBtn.className = "btn btn-secondary btn-small";
        replyBtn.textContent = "Ya voy";
        replyBtn.addEventListener("click", async () => {
          replyBtn.disabled = true;
          await api.replyAlert(alert.id, "Ya voy!");
          showToast("success", `Le avisaste a ${alert.fromName}`);
        });
        actions.appendChild(replyBtn);
      }

      const dismissBtn = document.createElement("button");
      dismissBtn.className = "icon-btn";
      dismissBtn.style.width = "26px";
      dismissBtn.style.height = "26px";
      dismissBtn.title = "Descartar";
      dismissBtn.textContent = "✕";
      dismissBtn.addEventListener("click", () => {
        api.dismissAlert(alert.id);
      });
      actions.appendChild(dismissBtn);

      li.appendChild(meta);
      li.appendChild(actions);
      els.alertsList.appendChild(li);
    }
  }

  function renderPeers(peers, cfg) {
    els.peersCount.textContent = String(peers.length);
    els.peerSearch.classList.toggle("hidden", peers.length < 5);

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const filtered = normalizedQuery
      ? peers.filter((p) => p.name.toLowerCase().includes(normalizedQuery))
      : peers;

    els.peersList.innerHTML = "";

    if (filtered.length === 0) {
      els.peersEmpty.classList.remove("hidden");
      if (peers.length > 0 && normalizedQuery) {
        els.emptyHint.textContent = `No hay nadie que coincida con "${searchQuery}".`;
      } else if (cfg.mode === "server") {
        els.emptyHint.textContent = `Esperando companeros conectados en #${cfg.room} (${cfg.serverUrl}).`;
      } else {
        els.emptyHint.textContent = `En modo LAN se detectan automaticamente todos los que esten en tu misma red y sala #${cfg.room}.`;
      }
      return;
    }

    els.peersEmpty.classList.add("hidden");

    for (const peer of filtered) {
      const li = document.createElement("li");
      li.className = "peer-item";

      const left = document.createElement("div");
      left.className = "peer-left";

      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.style.background = colorForString(peer.id || peer.name);
      avatar.textContent = initialsForName(peer.name);

      const nameEl = document.createElement("span");
      nameEl.className = "peer-name";
      nameEl.textContent = peer.name;

      left.appendChild(avatar);
      left.appendChild(nameEl);

      const btn = document.createElement("button");
      const inCooldown = (cooldownMap.get(peer.id) || 0) > Date.now();
      btn.className = inCooldown ? "btn btn-buzz sent" : "btn btn-buzz";
      btn.textContent = inCooldown ? "Enviado ✓" : "Dame bola";
      btn.disabled = inCooldown;

      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const res = await api.sendBuzz(peer.id);
        if (res.ok) {
          cooldownMap.set(peer.id, Date.now() + 2200);
          btn.classList.add("sent");
          btn.textContent = "Enviado ✓";
          showToast("success", `Cuadrado rojo enviado a ${peer.name}`);
          setTimeout(() => {
            if (currentState) renderPeers(currentState.peers, currentState.config);
          }, 2300);
        } else {
          btn.disabled = false;
          showToast("error", res.error || "No se pudo enviar la alerta");
        }
      });

      li.appendChild(left);
      li.appendChild(btn);
      els.peersList.appendChild(li);
    }
  }

  function render(state) {
    currentState = state;
    const cfg = state.config;

    if (!cfg.name) {
      els.obRoom.value = cfg.room || "oficina";
      setSelectedRadio("ob-mode", cfg.mode || "lan");
      els.obServerUrl.value = cfg.serverUrl || "";
      els.obServerToken.value = cfg.serverToken || "";
      syncOnboardingModeVisibility();
      setVisibleView("onboarding");
      return;
    }

    if (activeView === "onboarding") {
      setVisibleView("main");
    }

    els.headerName.textContent = cfg.name;
    const modeTag = cfg.mode === "server" ? "Server" : "LAN";
    els.headerSubtitle.textContent = `${modeTag} • #${cfg.room}${state.statusDetail ? ` • ${state.statusDetail}` : ""}`;
    els.statusDot.className = `status-dot status-${state.status}`;

    const isMac = navigator.platform.toLowerCase().includes("mac");
    els.shortcutLabel.textContent = (cfg.shortcut || "CommandOrControl+Shift+B").replace(
      "CommandOrControl",
      isMac ? "Cmd" : "Ctrl"
    );

    renderAlerts(state.alerts);
    renderPeers(state.peers, cfg);
  }

  // Event listeners
  document.querySelectorAll('input[name="ob-mode"]').forEach((radio) => {
    radio.addEventListener("change", syncOnboardingModeVisibility);
  });

  document.querySelectorAll('input[name="cfg-mode"]').forEach((radio) => {
    radio.addEventListener("change", syncSettingsModeVisibility);
  });

  els.obForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.obError.classList.add("hidden");

    const mode = getSelectedRadio("ob-mode");
    const res = await api.saveConfig({
      name: els.obName.value,
      room: els.obRoom.value,
      mode,
      serverUrl: mode === "server" ? els.obServerUrl.value : "",
      serverToken: mode === "server" ? els.obServerToken.value : "",
    });

    if (!res.ok) {
      els.obError.textContent = res.error || "Revisa los datos ingresados.";
      els.obError.classList.remove("hidden");
      return;
    }

    setVisibleView("main");
    if (res.state) render(res.state);
  });

  els.btnSettings.addEventListener("click", () => {
    if (!currentState) return;
    populateSettingsForm(currentState.config);
    setVisibleView("settings");
  });

  els.btnSettingsBack.addEventListener("click", () => {
    setVisibleView("main");
  });

  els.btnHide.addEventListener("click", () => {
    api.hideWindow();
  });

  els.btnClearAlerts.addEventListener("click", () => {
    api.clearAlerts();
  });

  els.peerSearch.addEventListener("input", () => {
    searchQuery = els.peerSearch.value;
    if (currentState) renderPeers(currentState.peers, currentState.config);
  });

  els.btnTestFlash.addEventListener("click", () => {
    api.testFlash();
  });

  els.btnCfgTest.addEventListener("click", () => {
    api.testFlash();
  });

  els.btnQuit.addEventListener("click", () => {
    api.quitApp();
  });

  els.settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.cfgError.classList.add("hidden");

    const mode = getSelectedRadio("cfg-mode");
    const seconds = Math.max(1, Math.min(30, Number(els.cfgAlertSeconds.value) || 5));
    const lanPort = Number(els.cfgLanPort.value) || 45678;

    const res = await api.saveConfig({
      name: els.cfgName.value,
      room: els.cfgRoom.value,
      mode,
      serverUrl: mode === "server" ? els.cfgServerUrl.value : "",
      serverToken: mode === "server" ? els.cfgServerToken.value : "",
      lanPort,
      alertPosition: els.cfgAlertPosition.value,
      alertDurationMs: seconds * 1000,
    });

    if (!res.ok) {
      els.cfgError.textContent = res.error || "No se pudo guardar.";
      els.cfgError.classList.remove("hidden");
      return;
    }

    setVisibleView("main");
    if (res.state) render(res.state);
    showToast("success", "Ajustes guardados");
  });

  // Update relative timestamps every 10s
  setInterval(() => {
    if (currentState && currentState.alerts.length > 0 && activeView === "main") {
      renderAlerts(currentState.alerts);
    }
  }, 10_000);

  api.onStateChange((state) => {
    render(state);
  });

  api.onToast((payload) => {
    showToast(payload.type, payload.text);
  });

  api.getState().then((state) => {
    render(state);
  });
})();
