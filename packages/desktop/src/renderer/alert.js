(() => {
  const container = document.getElementById("alert-container");
  const senderNameEl = document.getElementById("sender-name");
  const senderBadgeEl = document.getElementById("sender-badge");
  const senderMessageEl = document.getElementById("sender-message");
  const stage = document.getElementById("shape-stage");

  const shapeNodes = {
    square: document.getElementById("shape-square"),
    circle: document.getElementById("shape-circle"),
    star: document.getElementById("shape-star"),
    triangle: document.getElementById("shape-triangle"),
    heart: document.getElementById("shape-heart"),
  };

  let buzzClassTimer = null;

  function playBuzzSound() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      // Two short classic MSN-style buzz pulses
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

      setTimeout(() => {
        ctx.close().catch(() => {});
      }, 800);
    } catch {
      // Audio playback blocked or unavailable
    }
  }

  function applyShape(shape) {
    const validKey = shapeNodes[shape] ? shape : "square";
    for (const [key, node] of Object.entries(shapeNodes)) {
      if (node) {
        node.classList.toggle("hidden", key !== validKey);
      }
    }
  }

  container.addEventListener("click", () => {
    window.dameBolaAlert.openApp();
  });

  window.dameBolaAlert.onStartFlash((payload) => {
    const data =
      typeof payload === "object" && payload !== null
        ? payload
        : { senderName: "Alguien", shape: "square", color: "#ff1e1e", buzz: false, buzzSound: false };

    const senderName = data.senderName || "Alguien";
    senderNameEl.textContent = data.isReply ? `👋 ${senderName}` : senderName;

    if (data.badgeLabel) {
      senderBadgeEl.textContent = data.badgeLabel;
      senderBadgeEl.classList.remove("hidden");
    } else {
      senderBadgeEl.textContent = "";
      senderBadgeEl.classList.add("hidden");
    }

    if (senderMessageEl) {
      if (data.message) {
        senderMessageEl.textContent = data.message;
        senderMessageEl.classList.remove("hidden");
      } else {
        senderMessageEl.textContent = "";
        senderMessageEl.classList.add("hidden");
      }
    }

    document.documentElement.style.setProperty("--alert-color", data.color || "#ff1e1e");
    applyShape(data.shape || "square");

    // Restart flashing animation cleanly
    stage.classList.remove("flashing");
    container.classList.remove("buzzing");
    void stage.offsetWidth;
    stage.classList.add("flashing");

    if (buzzClassTimer) {
      clearTimeout(buzzClassTimer);
      buzzClassTimer = null;
    }

    if (data.buzz) {
      container.classList.add("buzzing");
      buzzClassTimer = setTimeout(() => {
        container.classList.remove("buzzing");
      }, 850);

      if (data.buzzSound) {
        playBuzzSound();
      }
    }
  });
})();
