"use strict";
/* WiFi Sense dashboard. Plain JS, no build step. */

const SVGNS = "http://www.w3.org/2000/svg";
const HISTORY_SECONDS = 300;
const SPARK_MAX = 12;

const S = {
  layout: null,        // {house_name, rooms, nodes, savable}
  snap: null,          // latest snapshot from the hub
  history: {},         // room id -> [[t, score, occupied], ...]
  draft: null,         // layout being edited in Setup
  dirty: false,
  editing: false,
  showLinks: true,
  showSim: true,
  ws: null,
  retry: 0,
  lastMsg: 0,
  planEls: null,       // cached SVG elements for live updates
};

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
};
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round1 = (v) => Math.round(v * 10) / 10;

function ago(ts) {
  if (ts === null || ts === undefined || !S.snap) return "never";
  const s = Math.max(0, S.snap.t - ts);
  if (s < 5) return "just now";
  if (s < 60) return `${Math.round(s)} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
function duration(sec) {
  if (sec < 60) return `${Math.round(sec)} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)} h`;
  return `${(sec / 86400).toFixed(1)} d`;
}
function clock(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function layout() { return S.editing || S.dirty ? S.draft : S.layout; }

/* ------------------------------------------------------------ websocket -- */

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => { S.retry = 0; };
  ws.onmessage = (ev) => {
    S.lastMsg = Date.now();
    const msg = JSON.parse(ev.data);
    if (msg.type === "hello") {
      S.layout = msg.layout;
      S.history = msg.history || {};
      if (!S.dirty) S.draft = structuredClone(S.layout);
      S.snap = msg.snapshot;
      renderStructure();
      renderLive();
    } else if (msg.type === "snapshot") {
      S.snap = msg.snapshot;
      appendHistory(S.snap);
      renderLive();
    } else if (msg.type === "layout") {
      S.layout = msg.layout;
      if (!S.dirty && !S.editing) S.draft = structuredClone(S.layout);
      renderStructure();
      renderLive();
    }
  };
  ws.onclose = () => {
    S.ws = null;
    setConn("bad", "Disconnected, retrying…");
    const delay = Math.min(10000, 500 * 2 ** S.retry++);
    setTimeout(connect, delay);
  };
}

function appendHistory(snap) {
  for (const r of snap.rooms) {
    const h = (S.history[r.id] ||= []);
    h.push([snap.t, r.score, r.state === "occupied"]);
    while (h.length && h[0][0] < snap.t - HISTORY_SECONDS) h.shift();
  }
}

function setConn(kind, text) {
  $("conn").className = `conn ${kind}`;
  $("conn-text").textContent = text;
}

setInterval(() => {
  if (S.ws && S.lastMsg && Date.now() - S.lastMsg > 5000) setConn("warn", "Hub not responding");
}, 2000);

/* ------------------------------------------------------------ structure -- */

function renderStructure() {
  const lay = layout();
  if (!lay) return;
  $("house-name").textContent = lay.house_name || "WiFi Sense";
  document.title = `${lay.house_name || "Home"} · WiFi Sense`;
  $("setup-demo").hidden = S.layout.savable !== false;
  buildPlan();
  buildRoomCards();
  renderSetup();
}

function planBounds(rooms, nodes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rooms) {
    if (!r.rect) continue;
    const [x, y, w, h] = r.rect;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
  }
  for (const n of nodes) {
    if (!n.pos) continue;
    x0 = Math.min(x0, n.pos[0]); y0 = Math.min(y0, n.pos[1]); x1 = Math.max(x1, n.pos[0]); y1 = Math.max(y1, n.pos[1]);
  }
  if (!isFinite(x0)) return null;
  const pad = 0.6;
  return [x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad];
}

function nodePos(lay, node) {
  if (node.pos) return node.pos;
  const room = lay.rooms.find((r) => r.id === node.room);
  if (room && room.rect) return [room.rect[0] + room.rect[2] / 2, room.rect[1] + room.rect[3] / 2];
  return null;
}

function buildPlan() {
  const lay = layout();
  const plan = $("plan");
  plan.replaceChildren();
  plan.classList.toggle("editing", S.editing);
  const bounds = planBounds(lay.rooms, lay.nodes.filter((n) => n.pos));
  $("plan-empty").hidden = !!bounds;
  plan.style.display = bounds ? "" : "none";
  S.planEls = { rooms: {}, links: {}, nodes: {}, ghosts: [] };
  if (!bounds) return;
  plan.setAttribute("viewBox", bounds.join(" "));
  const scale = Math.max(bounds[2], bounds[3]);
  const fs = clamp(scale / 32, 0.22, 0.6);

  const gRooms = svg("g");
  for (const r of lay.rooms) {
    if (!r.rect) continue;
    const [x, y, w, h] = r.rect;
    const g = svg("g", { class: "room", "data-room": r.id });
    const rect = svg("rect", { x, y, width: w, height: h, rx: 0.12, class: "room-rect", "data-drag": "room", "data-id": r.id });
    const glow = svg("rect", { x: x + 0.06, y: y + 0.06, width: Math.max(0, w - 0.12), height: Math.max(0, h - 0.12), rx: 0.1, class: "room-glow" });
    const name = svg("text", { x: x + 0.25, y: y + 0.25 + fs, "font-size": fs, class: "room-name" });
    name.textContent = r.name;
    const status = svg("text", { x: x + 0.25, y: y + 0.35 + 2 * fs, "font-size": fs * 0.8, class: "room-status" });
    g.append(rect, glow, name, status);
    if (S.editing) {
      const hs = clamp(scale / 45, 0.15, 0.35);
      g.append(svg("rect", { x: x + w - hs / 2, y: y + h - hs / 2, width: hs, height: hs, class: "handle", "data-drag": "resize", "data-id": r.id }));
    }
    gRooms.append(g);
    S.planEls.rooms[r.id] = { g, glow, status };
  }

  const gLinks = svg("g");
  const positioned = lay.nodes.map((n) => ({ ...n, p: nodePos(lay, n) })).filter((n) => n.p);
  for (let i = 0; i < positioned.length; i++) {
    for (let j = i + 1; j < positioned.length; j++) {
      const a = positioned[i], b = positioned[j];
      const key = [a.id, b.id].sort().join("-");
      const line = svg("line", { x1: a.p[0], y1: a.p[1], x2: b.p[0], y2: b.p[1], class: "link-line", "stroke-opacity": 0, "stroke-width": 1 });
      gLinks.append(line);
      S.planEls.links[key] = line;
    }
  }
  gLinks.style.display = S.showLinks ? "" : "none";
  S.planEls.linkGroup = gLinks;

  const gNodes = svg("g");
  for (const n of positioned) {
    const g = svg("g", { class: "node" });
    const dot = svg("circle", { cx: n.p[0], cy: n.p[1], r: clamp(scale / 70, 0.1, 0.22), class: "node-dot", "data-drag": "node", "data-id": n.id });
    const label = svg("text", { x: n.p[0] + fs * 0.7, y: n.p[1] - fs * 0.5, "font-size": fs * 0.7, class: "node-label" });
    label.textContent = n.id;
    const title = svg("title");
    title.textContent = n.name || n.id;
    dot.append(title);
    g.append(dot, label);
    gNodes.append(g);
    S.planEls.nodes[n.id] = g;
  }

  const gGhosts = svg("g");
  S.planEls.ghostGroup = gGhosts;
  S.planEls.ghostR = clamp(scale / 55, 0.14, 0.3);
  plan.append(gRooms, gLinks, gNodes, gGhosts);
}

function buildRoomCards() {
  const lay = layout();
  const box = $("rooms");
  box.replaceChildren();
  S.roomCards = {};
  if (!lay.rooms.length) {
    box.append(el("p", { class: "muted", text: "No rooms yet. Add them in Setup." }));
    return;
  }
  for (const r of lay.rooms) {
    const pill = el("span", { class: "pill", text: "—" });
    const detail = el("div", { class: "detail", text: "" });
    const canvas = el("canvas", { width: 300, height: 30, "aria-hidden": "true" });
    const card = el("div", { class: "room-card" }, el("div", { class: "name", text: r.name }), pill, canvas, detail);
    box.append(card);
    S.roomCards[r.id] = { card, pill, detail, canvas };
  }
}

/* ---------------------------------------------------------------- live --- */

function roomPhase(r) {
  if (!r.monitored) return "off";
  if (r.active) return "active";
  if (r.state === "occupied") return r.still ? "still" : "occupied";
  return "empty";
}
const PHASE_TEXT = { active: "Motion", occupied: "Occupied", still: "Still", empty: "Empty", off: "No coverage" };

function renderLive() {
  const snap = S.snap;
  if (!snap) return;
  const h = snap.house;
  const src = snap.source || {};

  if (!src.kind) setConn("warn", "Starting…");
  else if (src.kind === "simulation") setConn("ok", "Simulation");
  else if (src.kind === "replay") setConn(src.connected ? "ok" : "warn", src.connected ? "Replaying recording" : "Replay finished");
  else if (src.connected) setConn("ok", `Gateway on ${src.port}`);
  else setConn("bad", "Gateway not connected");

  const state = $("hero-state");
  if (h.warming_up || h.state === "starting") {
    state.textContent = "Learning…";
    state.className = "hero-state";
    $("hero-sub").textContent = "Measuring the background noise of every link. This takes under a minute.";
  } else if (h.state === "occupied") {
    state.textContent = h.active ? "Someone is moving" : "Someone is home";
    state.className = "hero-state occupied";
    $("hero-sub").textContent = `Last motion ${ago(h.last_motion)} · home for ${duration(snap.t - h.since)}`;
  } else {
    state.textContent = "Nobody home";
    state.className = "hero-state empty";
    $("hero-sub").textContent = `Empty for ${duration(snap.t - h.since)} · last motion ${ago(h.last_motion)}`;
  }
  const est = h.state === "occupied" ? h.people : 0;
  $("stat-people").textContent = h.warming_up ? "–" : est >= 4 ? "4+" : String(est);
  $("stat-people-label").textContent = h.people_method === "learned" ? "people (learned)" : "people (estimate)";
  const occ = snap.rooms.filter((r) => r.state === "occupied").length;
  $("stat-rooms").textContent = `${occ}/${snap.rooms.length}`;
  const configured = snap.nodes.filter((n) => n.configured);
  $("stat-nodes").textContent = `${configured.filter((n) => n.online || n.heard).length}/${configured.length}`;

  renderBanner(snap);
  const fresh = snap.nodes.filter((n) => !n.configured && (n.online || n.heard)).map((n) => n.id).join(",");
  if (fresh !== S.freshNodes) {
    S.freshNodes = fresh;
    if (!$("tab-setup").contains(document.activeElement)) renderSetup();
  }
  renderPlanLive(snap);
  renderRoomCards(snap);
  renderEvents(snap);
  renderNodes(snap);
  renderCalibration(snap);
}

function renderBanner(snap) {
  const banner = $("banner");
  const src = snap.source || {};
  let text = null, bad = false;
  if (src.kind === "serial" && !src.connected) {
    text = src.error ? `Gateway: ${src.error}` : "Waiting for the gateway node on the serial port…";
    bad = true;
  } else if (snap.stats && snap.stats.reports === 0 && src.kind === "serial") {
    text = "Connected to the gateway, but no reports yet. Are the other nodes powered and on the same channel?";
  } else if (snap.nodes.some((n) => !n.configured && (n.online || n.heard))) {
    text = "New nodes found. Assign them to rooms in Setup.";
  } else if (snap.calibration.state !== "idle") {
    text = snap.calibration.state === "waiting"
      ? `Calibration starts in ${snap.calibration.remaining_s} s. Please leave the house and close the door.`
      : `Calibrating… ${snap.calibration.remaining_s} s left. Keep the house empty.`;
  }
  banner.hidden = !text;
  if (text) { banner.textContent = text; banner.className = bad ? "banner bad" : "banner"; }
}

function renderPlanLive(snap) {
  const els = S.planEls;
  if (!els) return;
  for (const r of snap.rooms) {
    const e = els.rooms[r.id];
    if (!e) continue;
    const phase = roomPhase(r);
    e.g.setAttribute("class", `room ${phase === "off" ? "unmonitored" : ""} ${phase === "still" ? "occupied still" : ""} ${phase === "occupied" ? "occupied" : ""} ${phase === "active" ? "occupied active" : ""}`);
    e.glow.style.opacity = phase === "active" ? clamp(r.score / 25, 0.05, 0.35) : 0;
    e.status.textContent = phase === "empty" && r.last_motion ? `Empty · ${ago(r.last_motion)}` : PHASE_TEXT[phase];
  }
  const nodesById = Object.fromEntries(snap.nodes.map((n) => [n.id, n]));
  for (const [id, g] of Object.entries(els.nodes)) {
    const n = nodesById[id];
    g.setAttribute("class", `node ${n && (n.online || n.heard) ? "" : "offline"}`);
  }
  for (const line of Object.values(els.links)) { line.setAttribute("stroke-opacity", 0.06); line.setAttribute("stroke-width", 1); }
  for (const l of snap.links) {
    const line = els.links[`${l.a}-${l.b}`];
    if (!line) continue;
    if (!l.live) { line.setAttribute("stroke-opacity", 0.04); continue; }
    const a = clamp(l.activity / 10, 0, 1);
    line.setAttribute("stroke-opacity", (0.12 + 0.8 * a).toFixed(2));
    line.setAttribute("stroke-width", (1 + 3 * a).toFixed(1));
  }
  // simulated people (ground truth)
  const people = snap.sim ? snap.sim.people : [];
  $("show-sim-wrap").hidden = !snap.sim;
  els.ghostGroup.style.display = S.showSim ? "" : "none";
  while (els.ghosts.length < people.length) {
    const c = svg("circle", { r: els.ghostR, cx: 0, cy: 0, class: "ghost" });
    c.append(svg("title"));
    els.ghostGroup.append(c);
    els.ghosts.push(c);
  }
  els.ghosts.forEach((c, i) => {
    const p = people[i];
    c.style.display = p ? "" : "none";
    if (!p) return;
    c.style.transform = `translate(${p.x}px, ${p.y}px)`;
    c.firstChild.textContent = `${p.name}: ${p.activity}`;
  });
}

function renderRoomCards(snap) {
  if (!S.roomCards) return;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const css = getComputedStyle(document.documentElement);
  const cOcc = css.getPropertyValue("--occupied-soft").trim();
  const cLine = css.getPropertyValue("--active").trim();
  for (const r of snap.rooms) {
    const c = S.roomCards[r.id];
    if (!c) continue;
    const phase = roomPhase(r);
    c.card.className = `room-card ${phase === "off" ? "" : phase}`;
    c.pill.className = `pill ${phase}`;
    c.pill.textContent = PHASE_TEXT[phase];
    let detail;
    if (phase === "off") detail = "No link covers this room. Add a node here or move one closer.";
    else if (phase === "active") detail = `Motion now · occupied ${duration(snap.t - r.since)}`;
    else if (r.state === "occupied") detail = `Last motion ${ago(r.last_motion)} · occupied ${duration(snap.t - r.since)}`;
    else detail = r.last_motion ? `Last motion ${ago(r.last_motion)}` : "No motion seen yet";
    c.detail.textContent = detail;
    drawSpark(c.canvas, S.history[r.id] || [], snap.t, cOcc, cLine, dark);
  }
}

function drawSpark(canvas, hist, now, cOcc, cLine) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 300, h = canvas.clientHeight || 30;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (hist.length < 2) return;
  const x = (t) => w - ((now - t) / HISTORY_SECONDS) * w;
  ctx.fillStyle = cOcc;
  let start = null;
  for (const [t, , occ] of hist) {
    if (occ && start === null) start = t;
    if (!occ && start !== null) { ctx.fillRect(x(start), 0, x(t) - x(start), h); start = null; }
  }
  if (start !== null) ctx.fillRect(x(start), 0, w - x(start), h);
  ctx.strokeStyle = cLine;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  hist.forEach(([t, score], i) => {
    const px = x(t), py = h - 2 - (clamp(score, 0, SPARK_MAX) / SPARK_MAX) * (h - 4);
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.stroke();
}

function renderEvents(snap) {
  const list = $("events");
  const key = snap.events.length ? `${snap.events.length}:${snap.events[snap.events.length - 1].t}` : "0";
  if (list.dataset.key === key) return;
  list.dataset.key = key;
  list.replaceChildren();
  const events = [...snap.events].reverse();
  if (!events.length) list.append(el("li", { class: "muted", text: "Nothing yet. Room and house changes will appear here." }));
  for (const e of events) {
    list.append(el("li", { class: `k-${e.kind}` }, el("time", { text: clock(e.t) }), el("span", { text: e.text })));
  }
}

function renderNodes(snap) {
  const src = snap.source || {};
  const parts = [];
  if (src.kind === "serial") parts.push(`Serial: ${src.port || "auto"} · ${src.connected ? "connected" : "not connected"} · ${src.lines} lines`);
  if (src.kind === "simulation") parts.push(`Simulated house (${snap.sim ? snap.sim.count : 0} people at home right now)`);
  if (snap.stats) parts.push(`${snap.stats.reports} reports · ${snap.stats.bad_lines} bad lines`);
  if (snap.mqtt) parts.push(`MQTT: ${snap.mqtt.connected ? "connected" : snap.mqtt.error || "connecting"}`);
  $("source").textContent = parts.join("  ·  ");

  const lay = S.layout;
  const roomName = (id) => (lay.rooms.find((r) => r.id === id) || {}).name || "—";
  const tbody = $("nodes-table").tBodies[0];
  tbody.replaceChildren();
  for (const n of snap.nodes) {
    let status, cls;
    if (n.online) { status = "Online"; cls = "ok"; }
    else if (n.heard) { status = "Heard, reports not reaching gateway"; cls = "warn"; }
    else { status = n.last_seen ? `Offline (${ago(n.last_seen)})` : "Never seen"; cls = "bad"; }
    const idCell = el("td", { class: "mono" }, n.id, n.gateway ? el("span", { class: "badge", text: "gateway" }) : null);
    tbody.append(el("tr", {},
      idCell,
      el("td", { text: n.configured ? n.name : "New, not set up" }),
      el("td", { text: roomName(n.room) }),
      el("td", {}, el("span", { class: `status ${cls}`, text: status })),
      el("td", { class: "num", text: n.online ? duration(n.uptime_s) : "—" }),
      el("td", { class: "num", text: n.online ? String(n.peers) : "—" }),
    ));
  }
  const ltb = $("links-table").tBodies[0];
  ltb.replaceChildren();
  $("links-count").textContent = `(${snap.links.filter((l) => l.live).length} active of ${snap.links.length})`;
  for (const l of snap.links) {
    const base = l.calibrated ? "calibrated" : l.learning ? "learning…" : "self-learned";
    ltb.append(el("tr", { class: l.live ? "" : "muted" },
      el("td", { class: "mono", text: `${l.a} ↔ ${l.b}` }),
      el("td", { class: "num", text: l.rssi === null ? "—" : `${l.rssi} dBm` }),
      el("td", { class: "num", text: String(l.frames) }),
      el("td", { class: "num", text: l.activity.toFixed(1) }),
      el("td", { class: "num", text: l.calibrated ? l.static.toFixed(1) : "—" }),
      el("td", { text: l.live ? base : "no data" }),
    ));
  }
}

function renderCalibration(snap) {
  const cal = snap.calibration;
  const status = $("cal-status");
  if (cal.state === "waiting") status.textContent = `Starts in ${cal.remaining_s} s. Leave now and take your phone.`;
  else if (cal.state === "running") status.textContent = `Measuring… ${cal.remaining_s} s left.`;
  else if (cal.calibrated_at) status.textContent = `Last calibrated ${new Date(cal.calibrated_at * 1000).toLocaleString()} (${cal.links} links).`;
  else status.textContent = "Not calibrated yet. Detection still works using a self-learned noise floor.";
  $("cal-start").hidden = cal.state !== "idle";
  $("cal-cancel").hidden = cal.state === "idle";
  for (const sel of ["cal-delay", "cal-duration"]) $(sel).disabled = cal.state !== "idle";

  const tr = snap.training;
  const box = $("count-buttons");
  if (!box.childElementCount) {
    for (let n = 0; n <= 5; n++) {
      box.append(el("button", { class: "btn", "data-count": n, text: n === 5 ? "5+" : String(n), onclick: () => startTraining(n) }));
    }
  }
  for (const b of box.children) b.disabled = !!tr.recording;
  const samples = Object.entries(tr.samples).map(([k, v]) => `${k} people: ${v}`).join(" · ");
  $("train-status").textContent = tr.recording
    ? `Recording for ${tr.recording.count} ${tr.recording.count === 1 ? "person" : "people"}… ${tr.recording.remaining_s} s left.`
    : `${samples || "No samples yet."}${tr.ready ? " · learned estimate active" : ""}`;
  $("train-stop").hidden = !tr.recording;
}

/* -------------------------------------------------------------- actions -- */

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

$("cal-start").onclick = () => api("POST", "/api/calibrate", {
  delay_s: Number($("cal-delay").value), duration_s: Number($("cal-duration").value),
}).catch((e) => alert(e.message));
$("cal-cancel").onclick = () => api("POST", "/api/calibrate/cancel");
function startTraining(count) {
  api("POST", "/api/training/start", { count, duration_s: 120 }).catch((e) => alert(e.message));
}
$("train-stop").onclick = () => api("POST", "/api/training/stop");
$("train-clear").onclick = () => {
  if (confirm("Delete all recorded head-count samples?")) api("POST", "/api/training/clear");
};

for (const btn of document.querySelectorAll(".tabs button")) {
  btn.addEventListener("click", () => selectTab(btn.dataset.tab));
}
for (const a of document.querySelectorAll("[data-tab-link]")) {
  a.addEventListener("click", (e) => { e.preventDefault(); selectTab(a.dataset.tabLink); $("tab-setup").scrollIntoView({ behavior: "smooth" }); });
}
function selectTab(name) {
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const p of document.querySelectorAll(".tab-panel")) p.hidden = p.id !== `tab-${name}`;
  try { localStorage.setItem("wifisense-tab", name); } catch (_) { /* private mode */ }
}
try { const t = localStorage.getItem("wifisense-tab"); if (t) selectTab(t); } catch (_) { /* ignore */ }

$("show-links").onchange = (e) => { S.showLinks = e.target.checked; if (S.planEls && S.planEls.linkGroup) S.planEls.linkGroup.style.display = S.showLinks ? "" : "none"; };
$("show-sim").onchange = (e) => { S.showSim = e.target.checked; renderLive(); };

/* ---------------------------------------------------------------- setup -- */

function markDirty() {
  S.dirty = true;
  $("save-layout").disabled = false;
  $("discard-layout").disabled = false;
  $("save-msg").textContent = "Unsaved changes";
  $("save-msg").className = "save-msg";
}

function slug(name, taken) {
  let base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "room";
  if (!/^[a-z0-9]/.test(base)) base = `r${base}`;
  let id = base, i = 2;
  while (taken.has(id)) id = `${base}_${i++}`;
  return id;
}

function renderSetup() {
  const lay = S.draft;
  if (!lay) return;
  const house = $("house-input");
  if (document.activeElement !== house) house.value = lay.house_name || "";

  const rtb = $("rooms-form").tBodies[0];
  rtb.replaceChildren();
  lay.rooms.forEach((r, idx) => {
    const name = el("input", { value: r.name, "aria-label": "Room name", oninput: (e) => { r.name = e.target.value; markDirty(); buildPlan(); renderLive(); } });
    const hold = el("input", { class: "n", type: "number", min: 0.5, step: 0.5, value: round1(r.hold_s / 60), "aria-label": "Minutes to stay occupied",
      oninput: (e) => { const v = Number(e.target.value); if (v > 0) { r.hold_s = Math.round(v * 60); markDirty(); } } });
    const size = r.rect ? `${round1(r.rect[2])} × ${round1(r.rect[3])} m` : el("button", { class: "btn small", text: "Add to plan", onclick: () => { r.rect = freeSpot(lay); markDirty(); buildPlan(); renderSetup(); renderLive(); } });
    const del = el("button", { class: "btn small danger", text: "Remove", onclick: () => {
      lay.rooms.splice(idx, 1);
      for (const n of lay.nodes) if (n.room === r.id) n.room = null;
      markDirty(); buildPlan(); buildRoomCards(); renderSetup(); renderLive();
    } });
    rtb.append(el("tr", {}, el("td", {}, name), el("td", { class: "mono", text: r.id }), el("td", { class: "num" }, hold), el("td", {}, size), el("td", {}, del)));
  });

  const ntb = $("nodes-form").tBodies[0];
  ntb.replaceChildren();
  const seen = new Set(lay.nodes.map((n) => n.id));
  const rows = lay.nodes.map((n) => ({ node: n, configured: true }));
  if (S.snap) for (const n of S.snap.nodes) if (!seen.has(n.id) && (n.online || n.heard)) rows.push({ node: { id: n.id, name: "", room: null, pos: null }, configured: false });
  for (const { node: n, configured } of rows) {
    const name = el("input", { value: n.name || "", placeholder: "e.g. Kitchen shelf", "aria-label": "Node name", disabled: !configured,
      oninput: (e) => { n.name = e.target.value; markDirty(); } });
    const room = el("select", { "aria-label": "Room", disabled: !configured, onchange: (e) => {
      n.room = e.target.value || null;
      const r = lay.rooms.find((x) => x.id === n.room);
      if (r && r.rect && !n.pos) n.pos = [round1(r.rect[0] + r.rect[2] / 2), round1(r.rect[1] + r.rect[3] / 2)];
      markDirty(); buildPlan(); renderLive();
    } }, el("option", { value: "", text: "—" }), ...lay.rooms.map((r) => el("option", { value: r.id, text: r.name, selected: r.id === n.room })));
    const pos = n.pos ? `${round1(n.pos[0])}, ${round1(n.pos[1])}` : "room centre";
    const action = configured
      ? el("button", { class: "btn small danger", text: "Remove", onclick: () => { lay.nodes.splice(lay.nodes.indexOf(n), 1); markDirty(); buildPlan(); renderSetup(); renderLive(); } })
      : el("button", { class: "btn small", text: "Set up", onclick: () => { lay.nodes.push(n); markDirty(); renderSetup(); } });
    ntb.append(el("tr", { class: configured ? "" : "muted" }, el("td", { class: "mono", text: n.id }), el("td", {}, name), el("td", {}, room), el("td", { class: "small", text: pos }), el("td", {}, action)));
  }
}

function freeSpot(lay) {
  const b = planBounds(lay.rooms, []);
  if (!b) return [0, 0, 4, 3];
  return [round1(b[0] + 0.6), round1(b[1] + b[3] - 0.6 + 0.5), 4, 3];
}

$("house-input").oninput = (e) => { S.draft.house_name = e.target.value; markDirty(); };
$("add-room").onclick = () => {
  const lay = S.draft;
  const name = prompt("Room name", "New room");
  if (!name) return;
  const id = slug(name, new Set(lay.rooms.map((r) => r.id)));
  lay.rooms.push({ id, name: name.slice(0, 48), rect: freeSpot(lay), hold_s: 300 });
  markDirty(); buildPlan(); buildRoomCards(); renderSetup(); renderLive();
};
$("add-node").onclick = () => {
  const input = $("new-node-id");
  const id = input.value.trim().toLowerCase();
  if (!/^[0-9a-f]{4}$/.test(id)) { alert("A node ID is 4 hex characters, e.g. a4f2"); return; }
  if (S.draft.nodes.some((n) => n.id === id)) { alert("That node is already listed"); return; }
  S.draft.nodes.push({ id, name: "", room: null, pos: null });
  input.value = "";
  markDirty(); renderSetup();
};
$("edit-toggle").onclick = () => {
  S.editing = !S.editing;
  if (S.editing && !S.dirty) S.draft = structuredClone(S.layout);
  $("edit-toggle").textContent = S.editing ? "Done editing" : "Edit floor plan";
  $("edit-hint").hidden = !S.editing;
  buildPlan(); renderLive();
  if (S.editing) $("plan").scrollIntoView({ behavior: "smooth", block: "center" });
};
$("save-layout").onclick = async () => {
  const msg = $("save-msg");
  try {
    const res = await api("PUT", "/api/layout", S.draft);
    S.dirty = false;
    S.editing = false;
    $("edit-toggle").textContent = "Edit floor plan";
    $("edit-hint").hidden = true;
    $("save-layout").disabled = true;
    $("discard-layout").disabled = true;
    msg.textContent = res.saved ? "Saved" : "Applied (demo mode, not saved to disk)";
    msg.className = "save-msg";
  } catch (e) {
    msg.textContent = e.message;
    msg.className = "save-msg bad";
  }
};
$("discard-layout").onclick = () => {
  S.draft = structuredClone(S.layout);
  S.dirty = false;
  S.editing = false;
  $("edit-toggle").textContent = "Edit floor plan";
  $("edit-hint").hidden = true;
  $("save-layout").disabled = true;
  $("discard-layout").disabled = true;
  $("save-msg").textContent = "";
  renderStructure(); renderLive();
};

/* floor-plan dragging (edit mode) */
let drag = null;
function svgPoint(evt) {
  const plan = $("plan");
  const pt = plan.createSVGPoint();
  pt.x = evt.clientX; pt.y = evt.clientY;
  return pt.matrixTransform(plan.getScreenCTM().inverse());
}
const snap01 = (v) => Math.round(v * 10) / 10;
$("plan").addEventListener("pointerdown", (e) => {
  if (!S.editing) return;
  const t = e.target.closest("[data-drag]");
  if (!t) return;
  const lay = S.draft;
  const p = svgPoint(e);
  const id = t.dataset.id;
  if (t.dataset.drag === "node") {
    const n = lay.nodes.find((x) => x.id === id);
    drag = { kind: "node", item: n, start: p, orig: [...(nodePos(lay, n) || [p.x, p.y])] };
  } else {
    const r = lay.rooms.find((x) => x.id === id);
    drag = { kind: t.dataset.drag, item: r, start: p, orig: [...r.rect] };
  }
  $("plan").setPointerCapture(e.pointerId);
  e.preventDefault();
});
$("plan").addEventListener("pointermove", (e) => {
  if (!drag) return;
  const p = svgPoint(e);
  const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
  if (drag.kind === "node") drag.item.pos = [snap01(drag.orig[0] + dx), snap01(drag.orig[1] + dy)];
  else if (drag.kind === "room") drag.item.rect = [snap01(drag.orig[0] + dx), snap01(drag.orig[1] + dy), drag.orig[2], drag.orig[3]];
  else drag.item.rect = [drag.orig[0], drag.orig[1], Math.max(0.5, snap01(drag.orig[2] + dx)), Math.max(0.5, snap01(drag.orig[3] + dy))];
  markDirty();
  buildPlan();
  renderLive();
});
const endDrag = () => { if (drag) { drag = null; renderSetup(); } };
$("plan").addEventListener("pointerup", endDrag);
$("plan").addEventListener("pointercancel", endDrag);

window.addEventListener("resize", () => { if (S.snap) renderRoomCards(S.snap); });
connect();
