/**
 * E.V.A — Evacuation Vigilance Assistant
 * Core Application Controller
 */
(() => {
  const STORAGE_KEY = "eva_roster_v1";
  const ESP_CFG_KEY = "eva_esp_cfg_v1";

  const DEFAULT_ROSTER = [
    { uid: "A4:7F:12:9C", name: "Aarav Sharma", room: 1, safe: false, reader: null, time: "-" },
    { uid: "B9:3E:41:08", name: "Priya Nair", room: 1, safe: false, reader: null, time: "-" },
    { uid: "C1:88:D2:55", name: "Rohan Verma", room: 2, safe: false, reader: null, time: "-" },
    { uid: "D7:20:9A:44", name: "Meera Kapoor", room: 2, safe: false, reader: null, time: "-" },
    { uid: "E2:5B:77:19", name: "Karthik Iyer", room: 3, safe: false, reader: null, time: "-" },
    { uid: "F5:14:63:8A", name: "Ananya Sen", room: 4, safe: false, reader: null, time: "-" }
  ];

  const state = {
    mode: "sim", // "sim" | "live"
    flameDetected: false,
    flameAnalog: 42,
    quakeDetected: false,
    quakeGForce: 0.02,
    manualBuzzer: false,
    autoVoiceEnabled: true,
    rooms: { 1: 2, 2: 2, 3: 1, 4: 1 },
    roster: loadRoster(),
    lastRfidScan: null,
    unoConnected: false,
    nanoConnected: false,
    espConnected: false,
    unoWriter: null,
    espPollTimer: null,
    espEndpoint: "",
    espPollMs: 1500,
    lastEspRfidHandled: "",
    seismicHistory: new Array(70).fill(0.02),
    activeEmergencySignature: "none"
  };

  const audio = new window.EvaAudioEngine();
  const incidents = new window.EvaIncidentTracker();

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function loadRoster() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return structuredClone(DEFAULT_ROSTER);
  }

  function saveRoster() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.roster));
    } catch {}
  }

  function formatTime(date = new Date()) {
    return date.toLocaleTimeString([], { hour12: false });
  }

  function logEvent(message, severity = "info") {
    const logEl = $("eventLog");
    if (!logEl) return;
    const item = document.createElement("div");
    item.className = `log-entry sev-${severity}`;
    item.innerHTML = `<span class="log-time">[${formatTime()}]</span><span>${escapeHtml(message)}</span>`;
    logEl.prepend(item);
    while (logEl.children.length > 80) {
      logEl.removeChild(logEl.lastChild);
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  // Recompute room counts from roster if desired, or keep IR counters independent & synced on RFID scan
  function syncInitialRoomsFromRoster() {
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const p of state.roster) {
      if (!p.safe && counts[p.room] !== undefined) {
        counts[p.room]++;
      }
    }
    state.rooms = counts;
  }

  function getTotalInside() {
    return state.rooms[1] + state.rooms[2] + state.rooms[3] + state.rooms[4];
  }

  function getTotalSafe() {
    return state.roster.filter((p) => p.safe).length;
  }

  // Tabs
  function initTabs() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        switchTab(tab);
      });
    });
    $("btnGoRegistry")?.addEventListener("click", () => switchTab("registry"));
  }

  function switchTab(tab) {
    document.querySelectorAll(".nav-tab").forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tab}`);
    });
  }

  // Alarm & Voice Orchestration
  function evaluateAlarms(forceSpeak = false) {
    const fire = state.flameDetected;
    const quake = state.quakeDetected;
    const manual = state.manualBuzzer;

    let sig = "none";
    if (fire && quake) sig = "dual";
    else if (fire) sig = "fire";
    else if (quake) sig = "quake";
    else if (manual) sig = "manual";

    const changed = sig !== state.activeEmergencySignature;
    state.activeEmergencySignature = sig;

    if (sig === "none") {
      audio.stopAll();
      sendUnoCommand("ALARM:CLEAR");
      $("voiceTranscript").textContent =
        "Standby. Automated evacuation voice-over will broadcast here when flame or seismic activity is detected.";
      // End active incident when all alarms clear
      if (incidents.activeIncident) {
        incidents.endIncident();
        renderReportsTab();
      }
    } else if (changed || forceSpeak) {
      // Start a new incident when a new emergency signature appears
      if (changed && sig !== "none") {
        incidents.startIncident(sig, state.rooms, state.roster);
        renderReportsTab();
      }
      audio.startAlarmLoop(sig);
      if (sig === "manual") {
        audio.stopVoiceLoop();
        sendUnoCommand("BUZZER:ON");
        $("voiceTranscript").textContent =
          "Manual Buzzer Alarm active. Operators can trigger automated evacuation voice-over or silence when clear.";
      } else {
        sendUnoCommand("ALARM:ON");
        if (state.autoVoiceEnabled) {
          const inside = getTotalInside();
          const occMsg = `${inside} ${inside === 1 ? "person is" : "people are"} currently detected inside Office Rooms 1 through 4.`;
          audio.startEmergencyVoiceLoop(sig, occMsg);
        }
      }
    }

    renderAll();
  }

  async function sendUnoCommand(cmd) {
    if (!state.unoWriter) return;
    try {
      const encoder = new TextEncoder();
      await state.unoWriter.write(encoder.encode(cmd + "\n"));
    } catch {}
  }

  // Actions
  function triggerFire(active) {
    if (state.flameDetected === active) return;
    state.flameDetected = active;
    state.flameAnalog = active ? 890 : 42;
    logEvent(
      active
        ? "ARDUINO UNO: Flame detected! Automated buzzer & speaker voice-over engaged."
        : "ARDUINO UNO: Flame sensor cleared.",
      active ? "fire" : "safe"
    );
    evaluateAlarms(active);
  }

  function triggerQuake(active) {
    if (state.quakeDetected === active) return;
    state.quakeDetected = active;
    state.quakeGForce = active ? 1.48 : 0.02;
    logEvent(
      active
        ? "ARDUINO NANO: Earthquake seismic threshold exceeded! Automated buzzer & voice-over engaged."
        : "ARDUINO NANO: Seismic activity stabilized.",
      active ? "quake" : "safe"
    );
    evaluateAlarms(active);
  }

  function toggleManualBuzzer() {
    state.manualBuzzer = !state.manualBuzzer;
    logEvent(
      state.manualBuzzer
        ? "OPERATOR: Manual Buzzer Alarm activated!"
        : "OPERATOR: Manual Buzzer Alarm turned OFF.",
      state.manualBuzzer ? "fire" : "info"
    );
    evaluateAlarms();
  }

  function resetAllAlerts() {
    state.flameDetected = false;
    state.flameAnalog = 42;
    state.quakeDetected = false;
    state.quakeGForce = 0.02;
    state.manualBuzzer = false;
    audio.stopAll();
    sendUnoCommand("ALARM:CLEAR");
    logEvent("SYSTEM: All active alarms and hazard states reset.", "info");
    evaluateAlarms();
  }

  function adjustRoomIR(roomNum, delta) {
    const next = Math.max(0, state.rooms[roomNum] + delta);
    if (next === state.rooms[roomNum]) return;
    state.rooms[roomNum] = next;
    logEvent(
      `ESP32 IR-${roomNum}: ${delta > 0 ? "Entry" : "Exit"} beam triggered (Room ${roomNum} count: ${next}).`,
      "info"
    );
    renderAll();
  }

  function scanRfidAtGate(readerNum, specificUid = null) {
    let person = null;
    if (specificUid) {
      person = state.roster.find((p) => p.uid.toUpperCase() === specificUid.toUpperCase());
      if (!person) {
        person = {
          uid: specificUid.toUpperCase(),
          name: `Visitor (${specificUid.slice(-5)})`,
          room: 1,
          safe: false,
          reader: null,
          time: "-"
        };
        state.roster.push(person);
      }
    } else {
      person = state.roster.find((p) => !p.safe);
    }

    if (!person) {
      logEvent(`RFID #${readerNum}: All registered personnel are already verified in Safe Assembly Area.`, "safe");
      flashGate(readerNum, "All personnel safe");
      return;
    }

    if (!person.safe && state.rooms[person.room] > 0) {
      state.rooms[person.room]--;
    }

    person.safe = true;
    person.reader = readerNum;
    person.time = formatTime();
    state.lastRfidScan = `${person.name} (${person.uid}) @ RFID #${readerNum}`;

    saveRoster();
    flashGate(readerNum, `${person.name} checked in`);
    logEvent(
      `RFID #${readerNum} (Safe Assembly Area): ${person.name} [${person.uid}] verified SAFE from Room ${person.room}.`,
      "safe"
    );
    // Log evacuation to active incident
    incidents.logEvacuation(person.uid, person.name, person.room, readerNum);
    renderAll();
    renderReportsTab();
  }

  function markInsideAgain(uid) {
    const person = state.roster.find((p) => p.uid === uid);
    if (!person) return;
    if (person.safe) {
      person.safe = false;
      person.reader = null;
      person.time = "-";
      state.rooms[person.room]++;
      saveRoster();
      logEvent(`ROSTER: ${person.name} returned to Office Room ${person.room}.`, "info");
      renderAll();
    }
  }

  function flashGate(readerNum, text) {
    const card = $(`rfidGate${readerNum}`);
    const status = $(`rfidStatus${readerNum}`);
    if (status) status.textContent = text;
    if (card) {
      card.classList.add("scan-flash");
      setTimeout(() => card.classList.remove("scan-flash"), 1400);
    }
  }

  function loadDemoShift() {
    state.roster = structuredClone(DEFAULT_ROSTER);
    syncInitialRoomsFromRoster();
    state.lastRfidScan = null;
    saveRoster();
    $("rfidStatus1").textContent = "Ready for scan";
    $("rfidStatus2").textContent = "Ready for scan";
    logEvent("ESP32 SIM: Demo office shift loaded across Rooms 1–4 (6 personnel).", "info");
    renderAll();
  }

  function simulateAllEvacuate() {
    const remaining = state.roster.filter((p) => !p.safe);
    if (remaining.length === 0) {
      logEvent("MUSTER: All personnel already accounted for at Safe Assembly Area.", "safe");
      return;
    }
    remaining.forEach((p, idx) => {
      setTimeout(() => {
        scanRfidAtGate((idx % 2) + 1, p.uid);
      }, idx * 350);
    });
  }

  // Render UI
  function renderAll() {
    const totalInside = getTotalInside();
    const totalSafe = getTotalSafe();
    const totalTracked = totalInside + totalSafe;
    const musterPct = totalTracked === 0 ? 100 : Math.round((totalSafe / totalTracked) * 100);

    // Body & Banner State
    document.body.classList.remove("state-nominal", "state-fire", "state-quake", "state-manual");
    const banner = $("alertBanner");
    banner.classList.remove("banner-fire", "banner-quake", "banner-manual");

    const titleEl = $("globalAlertTitle");
    const descEl = $("globalAlertDesc");

    if (state.flameDetected && state.quakeDetected) {
      document.body.classList.add("state-fire");
      banner.classList.add("banner-fire");
      titleEl.textContent = "CRITICAL DUAL EMERGENCY — FLAME & EARTHQUAKE DETECTED";
      descEl.textContent = `Uno Flame + Nano Seismic active! ${totalInside} inside Rooms 1–4. Automated buzzer & voice-over broadcasting.`;
    } else if (state.flameDetected) {
      document.body.classList.add("state-fire");
      banner.classList.add("banner-fire");
      titleEl.textContent = "FIRE EMERGENCY — ARDUINO UNO FLAME DETECTED";
      descEl.textContent = `Evacuate Office Rooms 1–4 immediately (${totalInside} remaining inside) to Safe Assembly Area.`;
    } else if (state.quakeDetected) {
      document.body.classList.add("state-quake");
      banner.classList.add("banner-quake");
      titleEl.textContent = "EARTHQUAKE ALERT — ARDUINO NANO SEISMIC TRIGGER";
      descEl.textContent = `Seismic vibration (${state.quakeGForce.toFixed(2)} g) detected! Automated buzzer & evacuation voice-over active.`;
    } else if (state.manualBuzzer) {
      document.body.classList.add("state-manual");
      banner.classList.add("banner-manual");
      titleEl.textContent = "MANUAL BUZZER ALARM ACTIVE";
      descEl.textContent = "Manual emergency buzzer triggered by operator.";
    } else {
      document.body.classList.add("state-nominal");
      titleEl.textContent = "ALL SYSTEMS NOMINAL — MONITORING ACTIVE";
      descEl.textContent = "Arduino Uno (Flame), ESP32 Wi-Fi (4x IR + 2x RFID), and Arduino Nano (Seismic) ready.";
    }

    // KPIs
    $("kpiTotalInside").textContent = String(totalInside);
    $("kpiTotalSafe").textContent = String(totalSafe);
    $("kpiRemaining").textContent = String(totalInside);
    $("kpiRemainingMeta").textContent =
      totalInside === 0
        ? "All rooms clear"
        : state.flameDetected || state.quakeDetected
          ? "EVACUATION IN PROGRESS"
          : "Inside Office Rooms 1–4";
    $("kpiCardRemaining").classList.toggle(
      "kpi-alert",
      totalInside > 0 && (state.flameDetected || state.quakeDetected)
    );

    const alarmActive = state.flameDetected || state.quakeDetected || state.manualBuzzer;
    $("kpiAlarmState").textContent = state.flameDetected
      ? "FIRE SIREN"
      : state.quakeDetected
        ? "QUAKE ALARM"
        : state.manualBuzzer
          ? "MANUAL BUZZER"
          : "STANDBY";
    $("kpiVoiceState").textContent =
      (state.flameDetected || state.quakeDetected) && state.autoVoiceEnabled
        ? "Voice-over broadcasting"
        : alarmActive
          ? "Buzzer sounding"
          : "Automated speaker armed";
    $("kpiCardAlarm").classList.toggle("kpi-alert", alarmActive);

    // Manual Buzzer Buttons
    $("btnManualBuzzer").classList.toggle("ringing", state.manualBuzzer);
    $("btnManualBuzzerLabel").textContent = state.manualBuzzer ? "Manual Buzzer: RINGING" : "Manual Buzzer: OFF";
    $("bigManualBuzzerBtn").classList.toggle("active", state.manualBuzzer);
    $("bigBuzzerTitle").textContent = state.manualBuzzer ? "STOP MANUAL BUZZER ALARM" : "RING MANUAL BUZZER ALARM";
    $("bigBuzzerSub").textContent = state.manualBuzzer
      ? "Alarm is currently ringing — click to silence manual buzzer"
      : "Click to sound manual alarm across dashboard & linked hardware";

    // Mute Button
    $("btnMuteLabel").textContent = audio.muted ? "Audio: MUTED" : "Audio: ON";

    // Building & Rooms Map
    const buildingZone = $("buildingZone");
    buildingZone.classList.toggle("hazard-fire", state.flameDetected);
    buildingZone.classList.toggle("hazard-quake", state.quakeDetected);
    $("corridorBar").classList.toggle("evacuating", state.flameDetected || state.quakeDetected);
    $("evacRouteBadge").classList.toggle("evac-active", state.flameDetected || state.quakeDetected);
    $("evacRouteBadge").textContent =
      state.flameDetected || state.quakeDetected ? "EVACUATE NOW" : "EXIT ROUTE READY";

    for (let r = 1; r <= 4; r++) {
      const count = state.rooms[r];
      $(`roomCount${r}`).textContent = String(count);
      $(`espR${r}`).textContent = String(count);
      const card = $(`roomCard${r}`);
      card.classList.toggle("occupied", count > 0);
      card.classList.toggle("hazard-alert", count > 0 && (state.flameDetected || state.quakeDetected));

      const dotsWrap = $(`roomDots${r}`);
      dotsWrap.innerHTML = "";
      const visibleDots = Math.min(count, 12);
      for (let i = 0; i < visibleDots; i++) {
        const dot = document.createElement("span");
        dot.className = "person-dot";
        dotsWrap.appendChild(dot);
      }
      if (count > 12) {
        const extra = document.createElement("span");
        extra.style.fontSize = "0.7rem";
        extra.textContent = `+${count - 12}`;
        dotsWrap.appendChild(extra);
      }
    }

    // Safe Assembly Area
    $("assemblyCountBadge").textContent = `${totalSafe} SAFE`;
    $("musterPercent").textContent = `${musterPct}%`;
    $("musterProgressBar").style.width = `${musterPct}%`;
    $("espLastRfid").textContent = state.lastRfidScan || "None yet";

    const chips = $("safeRosterChips");
    chips.innerHTML = "";
    const safePeople = state.roster.filter((p) => p.safe);
    if (safePeople.length === 0) {
      chips.innerHTML = `<span style="font-size:0.75rem;color:var(--muted)">No RFID check-ins recorded yet.</span>`;
    } else {
      safePeople.forEach((p) => {
        const chip = document.createElement("span");
        chip.className = "safe-chip";
        chip.textContent = `${p.name} • RFID #${p.reader || "?"}`;
        chips.appendChild(chip);
      });
    }

    // Board 1: Arduino Uno
    const flameEl = $("unoFlameState");
    flameEl.textContent = state.flameDetected ? "FLAME DETECTED" : "NO FLAME";
    flameEl.className = `metric-state ${state.flameDetected ? "danger" : "safe"}`;
    $("unoFlameAnalog").textContent = `${state.flameAnalog} / 1023`;
    $("unoFlameMeter").style.width = `${Math.min(100, Math.round((state.flameAnalog / 1023) * 100))}%`;
    $("unoDigitalPin").textContent = state.flameDetected ? "LOW (Flame Triggered)" : "HIGH (Safe)";
    $("unoConnBadge").textContent = state.unoConnected ? "USB SERIAL" : "SIMULATED";
    $("unoConnBadge").classList.toggle("connected", state.unoConnected);

    // Board 2: ESP32
    $("espConnBadge").textContent = state.espConnected ? "WI-FI LIVE" : "SIMULATED";
    $("espConnBadge").classList.toggle("connected", state.espConnected);

    // Board 3: Arduino Nano
    const quakeEl = $("nanoQuakeState");
    quakeEl.textContent = state.quakeDetected ? "EARTHQUAKE!" : "STABLE";
    quakeEl.className = `metric-state ${state.quakeDetected ? "warn" : "safe"}`;
    $("nanoGForce").textContent = `${state.quakeGForce.toFixed(2)} g`;
    $("nanoConnBadge").textContent = state.nanoConnected ? "USB SERIAL" : "SIMULATED";
    $("nanoConnBadge").classList.toggle("connected", state.nanoConnected);

    renderRosterTables();
  }

  function renderRosterTables() {
    const dashBody = $("dashboardRosterBody");
    const fullBody = $("fullRosterBody");
    dashBody.innerHTML = "";
    fullBody.innerHTML = "";

    state.roster.forEach((p) => {
      const statusBadge = p.safe
        ? `<span class="status-pill status-safe">Safe (RFID #${p.reader || 1})</span>`
        : `<span class="status-pill status-inside">Inside Room ${p.room}</span>`;

      const row1 = document.createElement("tr");
      row1.innerHTML = `
        <td><code>${escapeHtml(p.uid)}</code></td>
        <td>${escapeHtml(p.name)}</td>
        <td>Room ${p.room}</td>
        <td>${statusBadge}</td>
        <td>
          ${
            p.safe
              ? `<button class="btn btn-xs btn-ghost" data-mark-inside="${escapeHtml(p.uid)}">Return</button>`
              : `<button class="btn btn-xs btn-safe" data-scan-r1="${escapeHtml(p.uid)}">RFID #1</button>
                 <button class="btn btn-xs btn-safe" data-scan-r2="${escapeHtml(p.uid)}">RFID #2</button>`
          }
        </td>
      `;
      dashBody.appendChild(row1);

      const row2 = document.createElement("tr");
      row2.innerHTML = `
        <td><code>${escapeHtml(p.uid)}</code></td>
        <td>${escapeHtml(p.name)}</td>
        <td>Office Room ${p.room}</td>
        <td>${statusBadge}</td>
        <td>${p.reader ? `RFID #${p.reader}` : "-"}</td>
        <td>${escapeHtml(p.time || "-")}</td>
        <td>
          <button class="btn btn-xs btn-danger-outline" data-delete-uid="${escapeHtml(p.uid)}">Remove</button>
        </td>
      `;
      fullBody.appendChild(row2);
    });

    dashBody.querySelectorAll("[data-scan-r1]").forEach((b) =>
      b.addEventListener("click", () => scanRfidAtGate(1, b.dataset.scanR1))
    );
    dashBody.querySelectorAll("[data-scan-r2]").forEach((b) =>
      b.addEventListener("click", () => scanRfidAtGate(2, b.dataset.scanR2))
    );
    dashBody.querySelectorAll("[data-mark-inside]").forEach((b) =>
      b.addEventListener("click", () => markInsideAgain(b.dataset.markInside))
    );
    fullBody.querySelectorAll("[data-delete-uid]").forEach((b) =>
      b.addEventListener("click", () => {
        state.roster = state.roster.filter((x) => x.uid !== b.dataset.deleteUid);
        saveRoster();
        renderAll();
      })
    );
  }

  // Seismic Canvas Waveform
  function startSeismicOscilloscope() {
    const canvas = $("seismicCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    setInterval(() => {
      const target = state.quakeDetected
        ? 0.65 + Math.random() * 1.15
        : 0.015 + Math.random() * 0.03;

      if (state.mode === "sim" || !state.nanoConnected) {
        state.quakeGForce = target;
        $("nanoGForce").textContent = `${target.toFixed(2)} g`;
      }

      state.seismicHistory.push(state.quakeGForce);
      if (state.seismicHistory.length > 70) state.seismicHistory.shift();

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Grid line
      ctx.strokeStyle = "#172336";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Waveform
      ctx.strokeStyle = state.quakeDetected ? "#f59e0b" : "#10b981";
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.seismicHistory.forEach((val, idx) => {
        const x = (idx / (state.seismicHistory.length - 1)) * w;
        const amp = Math.min(1, val / 1.8) * (h * 0.42);
        const sign = idx % 2 === 0 ? -1 : 1;
        const y = h / 2 + sign * amp;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }, 140);
  }

  // Web Serial API for Arduino Uno & Arduino Nano
  async function connectSerialBoard(boardType) {
    if (!("serial" in navigator)) {
      alert("Web Serial API is supported in Chrome or Microsoft Edge over localhost / HTTPS.");
      logEvent("HARDWARE: Web Serial not available in this browser (use Chrome/Edge).", "info");
      return;
    }

    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 9600 });

      if (boardType === "uno") {
        state.unoConnected = true;
        state.unoWriter = port.writable?.getWriter() || null;
        logEvent("ARDUINO UNO: Connected via USB Serial (9600 baud).", "safe");
      } else {
        state.nanoConnected = true;
        logEvent("ARDUINO NANO: Connected via USB Serial (9600 baud).", "safe");
      }

      setMode("live");
      renderAll();

      const decoder = new TextDecoderStream();
      port.readable.pipeTo(decoder.writable).catch(() => {});
      const reader = decoder.readable.getReader();

      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          handleSerialJson(boardType, line.trim());
        }
      }
    } catch (err) {
      logEvent(`USB SERIAL (${boardType.toUpperCase()}): ${err.message || "Connection cancelled"}`, "info");
    }
  }

  function handleSerialJson(boardType, raw) {
    if (!raw.startsWith("{")) return;
    try {
      const data = JSON.parse(raw);
      if (data.board === "uno" || boardType === "uno") {
        if (typeof data.analog === "number") state.flameAnalog = data.analog;
        if (typeof data.flame === "boolean" && data.flame !== state.flameDetected) {
          triggerFire(data.flame);
        }
        if (typeof data.manualBuzzer === "boolean" && data.manualBuzzer && !state.manualBuzzer) {
          state.manualBuzzer = true;
          evaluateAlarms();
        }
        renderAll();
      } else if (data.board === "nano" || boardType === "nano") {
        if (typeof data.gForce === "number") state.quakeGForce = data.gForce;
        if (typeof data.quake === "boolean" && data.quake !== state.quakeDetected) {
          triggerQuake(data.quake);
        }
        renderAll();
      }
    } catch {}
  }

  // ESP32 Wi-Fi Polling
  function startEspPolling() {
    stopEspPolling();
    const url = $("espEndpointInput").value.trim();
    const ms = Math.max(500, Number($("espPollMsInput").value) || 1500);
    if (!url) {
      logEvent("ESP32: Enter a valid ESP32 Wi-Fi /status URL first.", "info");
      return;
    }

    state.espEndpoint = url;
    state.espPollMs = ms;
    localStorage.setItem(ESP_CFG_KEY, JSON.stringify({ url, ms }));
    setMode("live");

    const poll = async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        state.espConnected = true;

        if (Array.isArray(data.rooms) && data.rooms.length === 4) {
          state.rooms[1] = Number(data.rooms[0]) || 0;
          state.rooms[2] = Number(data.rooms[1]) || 0;
          state.rooms[3] = Number(data.rooms[2]) || 0;
          state.rooms[4] = Number(data.rooms[3]) || 0;
        }
        if (typeof data.rssi === "number") {
          $("espRssi").textContent = `${data.rssi} dBm`;
        }
        if (data.lastRfid && data.lastRfid !== state.lastEspRfidHandled) {
          state.lastEspRfidHandled = data.lastRfid;
          scanRfidAtGate(Number(data.lastReader) === 2 ? 2 : 1, data.lastRfid);
        }
        renderAll();
      } catch (err) {
        state.espConnected = false;
        renderAll();
      }
    };

    poll();
    state.espPollTimer = setInterval(poll, ms);
    logEvent(`ESP32 WI-FI: Polling ${url} every ${ms} ms.`, "info");
  }

  function stopEspPolling() {
    if (state.espPollTimer) {
      clearInterval(state.espPollTimer);
      state.espPollTimer = null;
    }
    state.espConnected = false;
    renderAll();
  }

  function setMode(mode) {
    state.mode = mode;
    $("btnModeSim").classList.toggle("active", mode === "sim");
    $("btnModeLive").classList.toggle("active", mode === "live");
    $("syncStatusNote").textContent =
      mode === "live"
        ? "Live Hardware mode active — listening for USB Serial (Uno/Nano) and ESP32 Wi-Fi telemetry."
        : "Simulation mode active — use demo buttons to test Flame, Earthquake, Room IR, RFID & Alarms.";
  }

  // Voice list initialization
  function populateVoices() {
    const sel = $("voiceSelect");
    if (!sel) return;
    const voices = audio.getVoices();
    sel.innerHTML = "";
    if (voices.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Default System Voice";
      sel.appendChild(opt);
      return;
    }
    voices.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.default) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function initFirmwareBlocks() {
    if (!window.EVA_FIRMWARE) return;
    $("codeUno").textContent = window.EVA_FIRMWARE.uno;
    $("codeEsp").textContent = window.EVA_FIRMWARE.esp;
    $("codeNano").textContent = window.EVA_FIRMWARE.nano;

    document.querySelectorAll(".copy-code-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = $(btn.dataset.target);
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.textContent);
          const orig = btn.textContent;
          btn.textContent = "Copied!";
          setTimeout(() => (btn.textContent = orig), 1400);
        } catch {}
      });
    });
  }

  function exportCsv() {
    const rows = [["UID", "Name", "AssignedRoom", "SafeAssemblyStatus", "RFIDReader", "Timestamp"]];
    state.roster.forEach((p) => {
      rows.push([
        p.uid,
        p.name,
        `Room ${p.room}`,
        p.safe ? "SAFE" : "INSIDE",
        p.reader ? `RFID #${p.reader}` : "-",
        p.time || "-"
      ]);
    });
    const csv = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `eva-evacuation-log-${Date.now()}.csv`;
    a.click();
  }

  function bindEvents() {
    $("btnModeSim").addEventListener("click", () => setMode("sim"));
    $("btnModeLive").addEventListener("click", () => setMode("live"));

    $("btnManualBuzzer").addEventListener("click", toggleManualBuzzer);
    $("bigManualBuzzerBtn").addEventListener("click", toggleManualBuzzer);
    $("btnResetAll").addEventListener("click", resetAllAlerts);

    $("btnMuteAudio").addEventListener("click", () => {
      audio.setMuted(!audio.muted);
      if (!audio.muted && state.activeEmergencySignature !== "none") {
        evaluateAlarms(true);
      }
      renderAll();
    });

    $("chkAutoVoice").addEventListener("change", (e) => {
      state.autoVoiceEnabled = e.target.checked;
      if (!state.autoVoiceEnabled) audio.stopVoiceLoop();
    });

    $("volumeSlider").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      $("volumeVal").textContent = `${v}%`;
      audio.setVolume(v / 100);
    });

    $("voiceSelect").addEventListener("change", (e) => {
      audio.setVoiceName(e.target.value);
    });

    $("btnTestFireVoice").addEventListener("click", () => {
      audio.playFireSirenPulse();
      audio.speak(
        `Test announcement. Flame detected by Arduino Uno. ${getTotalInside()} people inside Office Rooms 1 through 4. Please evacuate to the Safe Assembly Area.`
      );
      logEvent("AUDIO TEST: Fire alarm buzzer & speaker voice-over tested.", "info");
    });

    $("btnTestQuakeVoice").addEventListener("click", () => {
      audio.playQuakeAlertPulse();
      audio.speak(
        "Test announcement. Earthquake seismic vibration detected by Arduino Nano. Drop, cover, and hold on, then evacuate to the Safe Assembly Area."
      );
      logEvent("AUDIO TEST: Earthquake buzzer & speaker voice-over tested.", "info");
    });

    $("btnStopVoice").addEventListener("click", () => {
      audio.stopAll();
      logEvent("AUDIO: Manual stop triggered.", "info");
    });

    // Room IR buttons
    document.querySelectorAll("[data-action='ir-in']").forEach((btn) =>
      btn.addEventListener("click", () => adjustRoomIR(Number(btn.dataset.room), 1))
    );
    document.querySelectorAll("[data-action='ir-out']").forEach((btn) =>
      btn.addEventListener("click", () => adjustRoomIR(Number(btn.dataset.room), -1))
    );

    // RFID Safe Gates
    $("btnSimRfid1").addEventListener("click", () => scanRfidAtGate(1));
    $("btnSimRfid2").addEventListener("click", () => scanRfidAtGate(2));

    // Board Sim Buttons
    $("btnTriggerFire").addEventListener("click", () => triggerFire(true));
    $("btnClearFire").addEventListener("click", () => triggerFire(false));
    $("btnTriggerQuake").addEventListener("click", () => triggerQuake(true));
    $("btnClearQuake").addEventListener("click", () => triggerQuake(false));
    $("btnPopulateDemo").addEventListener("click", loadDemoShift);
    $("btnEvacuateAllSim").addEventListener("click", simulateAllEvacuate);

    // Hardware Connection Buttons
    $("btnConnectUno").addEventListener("click", () => connectSerialBoard("uno"));
    $("btnConnectNano").addEventListener("click", () => connectSerialBoard("nano"));
    $("btnConfigEsp").addEventListener("click", () => switchTab("hardware"));
    $("btnSaveEspConfig").addEventListener("click", startEspPolling);
    $("btnStopEspPoll").addEventListener("click", stopEspPolling);

    // Roster form
    $("addPersonForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const uid = $("newUid").value.trim().toUpperCase();
      const name = $("newName").value.trim();
      const room = Number($("newRoom").value);
      if (!uid || !name) return;

      const existing = state.roster.find((p) => p.uid === uid);
      if (existing) {
        existing.name = name;
        existing.room = room;
      } else {
        state.roster.push({ uid, name, room, safe: false, reader: null, time: "-" });
        state.rooms[room]++;
      }
      saveRoster();
      $("newUid").value = "";
      $("newName").value = "";
      logEvent(`ROSTER: Registered ${name} [${uid}] to Office Room ${room}.`, "info");
      renderAll();
    });

    $("btnClearLog").addEventListener("click", () => {
      $("eventLog").innerHTML = "";
    });
    $("btnExportCsv").addEventListener("click", exportCsv);

    // Incident Reports & PDF Export
    $("btnGenerateSummary")?.addEventListener("click", () => {
      const all = incidents.getAll();
      incidents.generateSummaryPdf(all);
      logEvent(`REPORT: Generated Summary PDF across ${all.length} incident(s).`, "info");
    });

    $("btnFilteredSummaryPdf")?.addEventListener("click", () => {
      const filtered = getFilteredIncidents();
      const fromVal = $("reportFromDate")?.value;
      const toVal = $("reportToDate")?.value;
      const fromDt = fromVal ? new Date(fromVal + "T00:00:00") : null;
      const toDt = toVal ? new Date(toVal + "T23:59:59") : null;
      incidents.generateSummaryPdf(filtered, fromDt, toDt);
      logEvent(`REPORT: Generated Filtered Summary PDF (${filtered.length} incident(s)).`, "info");
    });

    $("btnClearIncidents")?.addEventListener("click", () => {
      incidents.clearAll();
      renderReportsTab();
      logEvent("REPORT: Cleared stored incident history.", "info");
    });

    ["reportFromDate", "reportToDate", "reportTypeFilter"].forEach((id) => {
      $(id)?.addEventListener("change", renderReportsTab);
    });
  }

  function getFilteredIncidents() {
    let list = incidents.getAll();
    const fromVal = $("reportFromDate")?.value;
    const toVal = $("reportToDate")?.value;
    const typeVal = $("reportTypeFilter")?.value || "all";

    if (fromVal) {
      const fromDt = new Date(fromVal + "T00:00:00");
      list = list.filter((inc) => new Date(inc.startTime) >= fromDt);
    }
    if (toVal) {
      const toDt = new Date(toVal + "T23:59:59");
      list = list.filter((inc) => new Date(inc.startTime) <= toDt);
    }
    if (typeVal !== "all") {
      list = list.filter((inc) => inc.type === typeVal);
    }
    return list;
  }

  function renderReportsTab() {
    const all = incidents.getAll();
    const filtered = getFilteredIncidents();

    // Active incident card
    const activeCard = $("activeIncidentCard");
    if (activeCard) {
      if (incidents.activeIncident && !incidents.activeIncident.endTime) {
        const inc = incidents.activeIncident;
        activeCard.style.display = "block";
        $("activeIncTitle").textContent = `ONGOING ${inc.type.toUpperCase()} INCIDENT — ${inc.id}`;
        $("activeIncMeta").textContent = `Started ${new Date(inc.startTime).toLocaleString()} • ${inc.totalInsideAtStart} inside at start`;
        $("activeIncEvacuated").textContent = String(inc.totalEvacuated);
        $("activeIncRemaining").textContent = String(inc.totalRemaining);
      } else {
        activeCard.style.display = "none";
      }
    }

    // Aggregate stats
    if ($("incStatTotal")) {
      $("incStatTotal").textContent = String(all.length);
      $("incStatFires").textContent = String(all.filter((i) => i.type === "fire" || i.type === "dual").length);
      $("incStatQuakes").textContent = String(all.filter((i) => i.type === "quake" || i.type === "dual").length);
      $("incStatEvacuated").textContent = String(all.reduce((s, i) => s + i.totalEvacuated, 0));
      $("incStatResolved").textContent = String(all.filter((i) => i.resolved).length);
    }

    // Table rows
    const tbody = $("incidentTableBody");
    const emptyMsg = $("noIncidentsMsg");
    if (!tbody) return;
    tbody.innerHTML = "";

    if (emptyMsg) {
      emptyMsg.style.display = filtered.length === 0 ? "flex" : "none";
    }

    filtered.forEach((inc) => {
      const dur =
        inc.durationSec != null
          ? `${Math.floor(inc.durationSec / 60)}m ${inc.durationSec % 60}s`
          : "Ongoing";
      const statusPill = inc.resolved
        ? `<span class="status-pill status-resolved">Resolved</span>`
        : `<span class="status-pill status-active">Active</span>`;

      const row = document.createElement("tr");
      row.innerHTML = `
        <td><code>${escapeHtml(inc.id)}</code></td>
        <td><strong>${escapeHtml(inc.type.toUpperCase())}</strong></td>
        <td>${escapeHtml(new Date(inc.startTime).toLocaleString())}</td>
        <td>${escapeHtml(dur)}</td>
        <td>${inc.totalEvacuated}</td>
        <td>${inc.totalRemaining}</td>
        <td>${statusPill}</td>
        <td>
          <button class="btn btn-xs btn-primary" data-pdf-id="${escapeHtml(inc.id)}">📄 Print PDF</button>
          <button class="btn btn-xs btn-danger-outline" data-del-inc="${escapeHtml(inc.id)}">Delete</button>
        </td>
      `;
      tbody.appendChild(row);
    });

    tbody.querySelectorAll("[data-pdf-id]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inc = incidents.getById(btn.dataset.pdfId);
        if (inc) {
          incidents.generatePdf(inc);
          logEvent(`REPORT: Downloaded PDF for ${inc.id} (${inc.type.toUpperCase()}).`, "info");
        }
      })
    );

    tbody.querySelectorAll("[data-del-inc]").forEach((btn) =>
      btn.addEventListener("click", () => {
        incidents.deleteById(btn.dataset.delInc);
        renderReportsTab();
      })
    );
  }

  function init() {
    audio.onTranscriptChange = (txt) => {
      $("voiceTranscript").textContent = txt;
    };
    audio.onSpeakingChange = (speaking) => {
      const pill = $("speakerStatusPill");
      pill.textContent = speaking ? "VOICE-OVER ACTIVE" : "SPEAKER STANDBY";
      pill.classList.toggle("speaking", speaking);
    };

    syncInitialRoomsFromRoster();
    initTabs();
    initFirmwareBlocks();
    bindEvents();
    populateVoices();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = populateVoices;
    }

    try {
      const savedEsp = JSON.parse(localStorage.getItem(ESP_CFG_KEY) || "{}");
      if (savedEsp.url) $("espEndpointInput").value = savedEsp.url;
      if (savedEsp.ms) $("espPollMsInput").value = savedEsp.ms;
    } catch {}

    setInterval(() => {
      $("liveClock").textContent = formatTime();
    }, 1000);
    $("liveClock").textContent = formatTime();

    startSeismicOscilloscope();
    renderAll();
    renderReportsTab();
    logEvent("E.V.A Command Center initialized. Simulation ready; USB Serial & ESP32 Wi-Fi armed.", "info");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
