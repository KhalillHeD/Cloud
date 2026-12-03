// Real-Time Traffic Analytics dashboard (block 10). Plain JS + Leaflet; charts are inline SVG.
"use strict";

const CFG = window.APP_CONFIG || {};
const API = (CFG.apiBase || "").replace(/\/$/, "");
const LEVELS = ["free", "moderate", "heavy", "severe", "unknown"];
const LEVEL_LABEL = { free: "Free", moderate: "Moderate", heavy: "Heavy", severe: "Severe", unknown: "No data" };
const PAGES = {
  overview: ["Overview", "Replayed METR-LA traffic on monitored Los Angeles highways"],
  map: ["Live map", "Select a sensor to see its travel time and forecast"],
  roads: ["Roads", "Segments ranked by delay"],
  alerts: ["Alerts", "Congestion detected or forecast by the pipeline"],
  assistant: ["Assistant", "Ask about current traffic, forecasts or history"],
};
const TIMES = [-60, -45, -30, -15, 0, 15, 30, 60];
const QUESTIONS = ["Which roads will be congested in 30 minutes, and why?", "What is the traffic like right now?",
                   "Which hours are usually the most congested?"];
const MPS = 0.44704;

const state = { meta: {}, latest: null, view: [], mins: 0, selected: null, markers: {}, tick: 300, timer: null, chat: [],
                alerts: [], filter: "congested", alertFilter: "all", page: "overview", viewSeq: 0, detailSeq: 0 };

const $ = (id) => document.getElementById(id);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const colors = () => ({ free: css("--good"), moderate: css("--warning"), heavy: css("--serious"), severe: css("--critical"), unknown: css("--unknown") });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lv = (l) => (LEVELS.includes(l) ? l : "unknown");
const fmtTime = (ts) => (ts || "").slice(11, 16) || "–";
const fmtS = (s) => (s == null ? "–" : `${Math.round(s)} s`);
const fmtMph = (s) => (s == null ? "–" : `${Math.round(s)} mph`);
const fmtDelay = (d) => (d == null ? "–" : `${Math.round(d) > 0 ? "+" : ""}${Math.round(d)} s`);
const pill = (l) => `<span class="pill"><i class="dot ${lv(l)}"></i>${LEVEL_LABEL[lv(l)]}</span>`;
const congested = (v) => v.level === "heavy" || v.level === "severe";
const byDelay = (a, b) => (b.delay_s ?? -1e9) - (a.delay_s ?? -1e9);
const timed = () => state.page === "map" || state.page === "roads";
const addMin = (ts, m) => { const d = new Date(ts + "Z"); d.setUTCMinutes(d.getUTCMinutes() + m); return d.toISOString().slice(0, 19); };

async function api(path, opts) {
  const r = await fetch(API + path, opts);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
function showError(err) {
  if (err) console.error(err);
  $("error").hidden = !err;
  $("error").textContent = err ? `Could not load traffic data (${err.message}). Retrying automatically.` : "";
}
function press(group, test) { group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", test(b))); }

// ------------------------------------------------------------------ pages
function route() {
  const h = location.hash.slice(1);
  state.page = Object.hasOwn(PAGES, h) ? h : "overview";
  document.querySelectorAll("[data-view]").forEach((s) => { s.hidden = s.dataset.view !== state.page; });
  document.querySelectorAll("nav a").forEach((a) => (a.hash === `#${state.page}` ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  [$("page-title").textContent, $("page-sub").textContent] = PAGES[state.page];
  $("timebar").hidden = !timed();
  renderBadge();
  if (state.page === "overview" && state.mins) { state.mins = 0; loadView().catch(showError); }
  if (state.page === "overview" || state.page === "map") placeMap();
  if (state.page === "overview" && state.trend) drawTrend();
  renderMap();
  if (timed()) renderDetail();
  window.scrollTo(0, 0);
}
function renderBadge() {
  const m = timed() ? state.mins : 0, b = $("mode-badge");
  b.className = `badge ${m > 0 ? "forecast" : m < 0 ? "past" : "live"}`;
  b.textContent = m > 0 ? `Forecast +${m} min` : m < 0 ? `History −${-m} min` : "Live";
}

// ------------------------------------------------------------------ map
const map = L.map("map").setView([34.12, -118.32], 12);
// OpenStreetMap tiles, muted (and inverted in dark mode) by style.css so the sensors stand out
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches; };
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => renderMap());
// one Leaflet map, shown on the overview or on its own page
function placeMap() {
  const host = $(state.page === "overview" ? "map-overview" : "map-full");
  if ($("map").parentElement !== host) host.prepend($("map"));
  setTimeout(() => { map.invalidateSize(); fitMap(); }, 0);
}
function fitMap() {
  const pts = Object.values(state.meta).map((m) => [m.lat, m.lon]);
  if (pts.length) map.fitBounds(pts, { padding: [36, 36] });
}
function renderMap() {
  const c = colors(), byId = Object.fromEntries(state.view.map((v) => [v.sensor_id, v]));
  for (const [sid, m] of Object.entries(state.meta)) {
    const v = byId[sid], l = lv(v?.level), sel = sid === state.selected;
    const showSel = sel && state.page !== "overview";
    const style = { radius: showSel ? 11 : v && congested(v) ? 8 : 6, weight: showSel ? 4 : 1.5, fillColor: c[l], fillOpacity: 1,
                    color: showSel ? css("--ink") : v?.incident_flag ? "#6250d6" : css("--surface"), dashArray: state.mins > 0 ? "3 3" : null };
    let mk = state.markers[sid];
    if (!mk) {
      mk = state.markers[sid] = L.circleMarker([m.lat, m.lon], style).addTo(map).bindTooltip("");
      mk.on("click", () => { selectSensor(sid); if (state.page === "overview") location.hash = "map"; });
    } else mk.setStyle(style).setRadius(style.radius);
    mk.setTooltipContent(`<b>Sensor ${esc(sid)}</b><br>${LEVEL_LABEL[l]} · ${v?.speed_mph != null ? fmtMph(v.speed_mph) : "no reading"}${v?.incident_flag ? "<br>Synthetic incident" : ""}`);
  }
  for (const l of ["moderate", "heavy", "severe"]) for (const v of state.view) if (v.level === l) state.markers[v.sensor_id]?.bringToFront();
  state.markers[state.selected]?.bringToFront();
}

// ------------------------------------------------------------------ overview
function renderOverview() {
  const d = state.latest, s = d.summary, n = (l) => s.by_level[l]?.count || 0, pct = s.pct_congested || 0;
  $("headline").textContent = pct < 5 ? "Traffic is flowing freely" : pct < 15 ? "Mostly clear, with some slow spots" : pct < 30 ? "Congestion on several segments" : "Widespread congestion";
  $("pct").textContent = `${pct.toFixed(0)}%`;
  $("km-total").textContent = `${(s.congested_km || 0).toFixed(1)} of ${s.total_km.toFixed(1)} km`;
  $("n-cong").textContent = `${n("heavy") + n("severe")} / ${d.sensors.length}`;
  $("incidents").textContent = s.incidents ?? 0;
  const top = d.sensors.filter((v) => v.delay_s != null).sort(byDelay);
  $("worst").textContent = fmtDelay(top[0]?.delay_s);
  const shown = LEVELS.filter((l) => s.by_level[l]);
  $("dist").innerHTML = shown.map((l) => `<i class="${l}" style="flex:${s.by_level[l].km}" title="${LEVEL_LABEL[l]}: ${s.by_level[l].km.toFixed(1)} km"></i>`).join("");
  $("level-list").innerHTML = shown.map((l) => `<li title="${s.by_level[l].km.toFixed(1)} km"><i class="dot ${l}"></i><span>${LEVEL_LABEL[l]}</span><span>${s.by_level[l].count}</span></li>`).join("");
  const worst = top.filter(congested).slice(0, 5), max = Math.max(1, worst[0]?.delay_s || 0);
  $("top-roads").innerHTML = worst.map((v) =>
    `<li><button type="button" data-sid="${esc(v.sensor_id)}" class="${lv(v.level)}"><span>Sensor ${esc(v.sensor_id)} <small style="display:inline">${LEVEL_LABEL[lv(v.level)]}, ${fmtMph(v.speed_mph)}</small><span class="meter"><i style="width:${Math.max(2, v.delay_s / max * 100)}%"></i></span></span><b>${fmtDelay(v.delay_s)}</b></button></li>`
  ).join("") || `<li class="muted">No heavy or severe congestion now.</li>`;
}
const pastPct = new Map();   // slot -> % congested (past slots never change)
async function loadTrend() {
  const asOf = state.latest.as_of; if (!asOf) return;
  const slots = Array.from({ length: 12 }, (_, i) => addMin(asOf, -180 + i * 15)), hs = [15, 30, 60];
  const [fc] = await Promise.all([Promise.all(hs.map((h) => api(`/forecast?horizon=${h}`))),
    ...slots.filter((ts) => !pastPct.has(ts)).map(async (ts) => {
      try { const h = await api(`/history?ts=${ts}`); if (h.sensors.length) pastPct.set(ts, h.summary.pct_congested); } catch (e) { console.warn(e); }
    })]);
  const now = state.latest.summary.pct_congested || 0;
  state.trend = [...slots.filter((ts) => pastPct.has(ts)).map((ts) => ({ ts, v: pastPct.get(ts) })), { ts: asOf, v: now, now: true },
                 ...fc.filter((f) => f.available && f.target_ts > asOf).map((f) => ({ ts: f.target_ts, v: f.summary.pct_congested, fut: true }))];
  const f30 = fc[1].available ? fc[1].summary.pct_congested : null;
  $("outlook-line").textContent = f30 == null ? "" : Math.abs(f30 - now) < 2 ? "Little change is forecast over the next 30 minutes." : `Forecast to ${f30 > now ? "rise" : "ease"} to ${f30.toFixed(0)}% within 30 minutes.`;
  if (state.page === "overview") drawTrend();
}
function drawTrend() {
  const el = $("trend"), p = state.trend.map((q) => ({ ...q, t: Date.parse(q.ts + "Z") }));
  if (p.length < 2) { el.innerHTML = `<p class="muted">Not enough data yet.</p>`; return; }
  const W = Math.max(280, el.clientWidth), H = 270, l = 40, r = 44, t = 20, b = 28;
  const step = [5, 10, 20, 25].find((k) => k * 4 >= Math.max(...p.map((q) => q.v))) || 25, max = step * 4;
  const t0 = p[0].t, t1 = p[p.length - 1].t, x = (v) => l + (v - t0) / (t1 - t0) * (W - l - r), y = (v) => t + (1 - v / max) * (H - t - b);
  const past = p.filter((q) => !q.fut), now = past[past.length - 1], fut = [now, ...p.filter((q) => q.fut)], end = p[p.length - 1];
  const d = (list) => list.map((q, i) => `${i ? "L" : "M"}${x(q.t).toFixed(1)} ${y(q.v).toFixed(1)}`).join("");
  const label = (q, text, anchor) => `<text x="${x(q.t) + (anchor === "start" ? 9 : 0)}" y="${y(q.v) + (anchor === "start" ? 4 : -12)}" text-anchor="${anchor}" style="fill:var(--ink);font-weight:700">${text}</text>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of congested road over the last 3 hours and forecast">
    <defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--series-1)" stop-opacity=".35"/><stop offset="1" stop-color="var(--series-1)" stop-opacity="0"/></linearGradient></defs>
    ${[0, 1, 2, 3, 4].map((i) => `<line x1="${l}" x2="${W - r}" y1="${y(i * step)}" y2="${y(i * step)}" stroke="var(--grid)"/><text x="${l - 10}" y="${y(i * step) + 4}" text-anchor="end">${i * step}%</text>`).join("")}
    ${p.filter((q) => (t0 - q.t) % 36e5 === 0 || q.now).map((q) => `<text x="${x(q.t)}" y="${H - 6}" text-anchor="middle">${q.now ? "Now" : fmtTime(q.ts)}</text>`).join("")}
    <path d="${d(past)}L${x(now.t)} ${y(0)}L${x(past[0].t)} ${y(0)}Z" fill="url(#fade)"/>
    <line x1="${x(now.t)}" x2="${x(now.t)}" y1="${t}" y2="${H - b}" stroke="var(--axis)"/>
    <path d="${d(past)}" fill="none" stroke="var(--series-1)" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="${d(fut)}" fill="none" stroke="var(--series-1)" stroke-width="2.5" stroke-dasharray="5 5"/>
    ${fut.slice(1).map((q) => `<circle cx="${x(q.t)}" cy="${y(q.v)}" r="4.5" fill="var(--surface)" stroke="var(--series-1)" stroke-width="2"/>`).join("")}
    <circle cx="${x(now.t)}" cy="${y(now.v)}" r="6" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2"/>
    <text x="${x(now.t) + 12}" y="${y(now.v) + 22}" style="fill:var(--ink);font-weight:700">${now.v.toFixed(0)}%</text>${end.fut ? label(end, `${end.v.toFixed(0)}%`, "start") : ""}
    <line class="cross" y1="${t}" y2="${H - b}" stroke="var(--ink-2)" visibility="hidden"/></svg><div class="tip" hidden></div>
    <div class="keys"><span><i style="color:var(--series-1)"></i>Measured</span>${end.fut ? `<span><i style="color:var(--series-1);border-top-style:dashed"></i>XGBoost forecast</span>` : ""}</div>`;
  hover(el, p, x, W, (q) => `<b>${fmtTime(q.ts)}${q.fut ? " forecast" : ""}</b><br>${q.v.toFixed(1)}% congested`);
}

// ------------------------------------------------------------------ roads table
function renderTable() {
  const q = $("search").value.trim();
  const rows = state.view.filter((v) => state.meta[v.sensor_id] && (state.filter === "all" || congested(v)) && (!q || v.sensor_id.includes(q))).sort(byDelay);
  document.querySelector("#roads tbody").innerHTML = rows.map((v) =>
    `<tr data-sid="${esc(v.sensor_id)}" class="${v.sensor_id === state.selected ? "selected" : ""}">
      <td><button type="button">Sensor ${esc(v.sensor_id)}</button><small>${Math.round(state.meta[v.sensor_id].segment_length_m)} m${v.incident_flag ? " · synthetic incident" : ""}</small></td>
      <td>${pill(v.level)}</td><td class="num">${fmtMph(v.speed_mph)}</td><td class="num">${fmtS(v.expected_tt_s)}</td>
      <td class="num">${fmtS(v.travel_time_s)}</td><td class="num"><b>${fmtDelay(v.delay_s)}</b></td></tr>`
  ).join("") || `<tr><td colspan="6" class="muted">No matching segments.</td></tr>`;
}

// ------------------------------------------------------------------ sensor detail + chart
function selectSensor(sid) { state.selected = sid; renderMap(); renderTable(); renderDetail(); }

async function renderDetail() {
  const sid = state.selected, seq = ++state.detailSeq;
  if (!sid) return;
  const boxes = [...document.querySelectorAll("[data-detail]")];
  try {
    const h = await api(`/history?sensor_id=${encodeURIComponent(sid)}`);
    if (seq !== state.detailSeq) return;
    const now = state.latest?.sensors.find((s) => s.sensor_id === sid) || {}, m = state.meta[sid] || {}, fc = h.forecast || [];
    for (const box of boxes) {
      box.innerHTML = `<div class="card-head"><h2>Sensor ${esc(sid)}</h2>${pill(now.level)}</div>
        <div class="facts"><div><span>Speed now</span><b>${fmtMph(now.speed_mph)}</b></div><div><span>Free-flow speed</span><b>${fmtMph(m.free_flow_mph)}</b></div>
        <div><span>Travel time now</span><b>${fmtS(now.travel_time_s)}</b></div><div><span>Delay</span><b>${fmtDelay(now.delay_s)}</b></div></div>
        <h2>Travel time</h2><p class="muted">Seconds, last 6 hours and forecast</p><div class="plot"></div>
        <ul class="next">${fc.map((f) => `<li><span>+${f.horizon_min} min (${fmtTime(f.target_ts)})</span><span>${pill(f.level)} · ${fmtS(f.travel_time_s)}</span></li>`).join("") || `<li class="muted">No forecast for this slot yet.</li>`}</ul>`;
      if (box.offsetParent) drawChart(box.querySelector(".plot"), h.points || [], fc, m);
    }
  } catch (err) {
    if (seq === state.detailSeq) boxes.forEach((b) => { b.innerHTML = `<p class="muted">Could not load sensor ${esc(sid)}: ${esc(err.message)}</p>`; });
  }
}

function drawChart(el, pts, fc, m) {
  const W = Math.max(280, el.clientWidth), H = 250, l = 38, r = 12, t = 12, b = 28;
  const past = pts.map((p) => ({ ...p, t: Date.parse(p.ts + "Z") }));
  const future = fc.map((f) => ({ ...f, ts: f.target_ts, t: Date.parse(f.target_ts + "Z"), fut: true }));
  const all = [...past, ...future], last = past[past.length - 1];
  if (all.length < 2) { el.innerHTML = `<p class="muted">Not enough data yet.</p>`; return; }
  const ff = m.segment_length_m / (m.free_flow_mph * MPS);
  const top = Math.max(1, ...all.flatMap((p) => [p.travel_time_s || 0, p.expected_tt_s || 0]), ff || 0);
  const mag = 10 ** Math.floor(Math.log10(top / 4)), step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k * 4 >= top), max = step * 4;
  const t0 = all[0].t, t1 = all[all.length - 1].t;
  const x = (v) => l + (v - t0) / (t1 - t0) * (W - l - r), y = (v) => t + (1 - v / max) * (H - t - b);
  const line = (list, key, color, extra = "") => {
    let pen = false;
    const d = list.map((p) => {
      if (p[key] == null) { pen = false; return ""; }
      const s = `${pen ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p[key]).toFixed(1)}`; pen = true; return s;
    }).join("");
    return `<path d="${d}" fill="none" stroke="var(--${color})" stroke-width="2" stroke-linejoin="round" ${extra}/>`;
  };
  const five = [0, 1, 2, 3, 4];
  const grid = five.map((i) => `<line x1="${l}" x2="${W - r}" y1="${y(i * step)}" y2="${y(i * step)}" stroke="var(--grid)"/><text x="${l - 8}" y="${y(i * step) + 4}" text-anchor="end">${+(i * step).toFixed(1)}</text>`).join("");
  const xt = five.map((i) => { const v = t0 + (t1 - t0) * i / 4; return `<text x="${x(v)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === 4 ? "end" : "middle"}">${new Date(v).toISOString().slice(11, 16)}</text>`; }).join("");
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Travel time over the last 6 hours and forecast">${grid}${xt}
    ${future.length && last ? `<rect x="${x(last.t)}" y="${t}" width="${x(t1) - x(last.t)}" height="${H - t - b}" fill="var(--accent-soft)"/>` : ""}
    ${Number.isFinite(ff) ? `<line x1="${l}" x2="${W - r}" y1="${y(ff)}" y2="${y(ff)}" stroke="var(--unknown)" stroke-width="1.5" stroke-dasharray="2 4"/>` : ""}
    ${line(all, "expected_tt_s", "series-2")}${line(past, "travel_time_s", "series-1")}
    ${future.length ? line(last ? [last, ...future] : future, "travel_time_s", "series-1", 'stroke-dasharray="5 4"') : ""}
    ${future.filter((p) => p.travel_time_s != null).map((p) => `<circle cx="${x(p.t)}" cy="${y(p.travel_time_s)}" r="4" fill="var(--surface)" stroke="var(--series-1)" stroke-width="2"/>`).join("")}
    <line class="cross" y1="${t}" y2="${H - b}" stroke="var(--axis)" visibility="hidden"/></svg><div class="tip" hidden></div>
    <div class="keys"><span><i style="color:var(--series-1)"></i>Actual</span>${future.length ? `<span><i style="color:var(--series-1);border-top-style:dashed"></i>Forecast</span>` : ""}<span><i style="color:var(--series-2)"></i>Usual</span><span><i style="color:var(--unknown);border-top-style:dotted"></i>Free-flow</span></div>`;
  hover(el, all, x, W, (p) => `<b>${fmtTime(p.ts)}${p.fut ? " forecast" : ""}</b> · ${LEVEL_LABEL[lv(p.level)]}<br>Travel time ${fmtS(p.travel_time_s)}<br>Usual ${fmtS(p.expected_tt_s)}`);
}

function hover(el, pts, x, W, html) {
  const svg = el.querySelector("svg"), tip = el.querySelector(".tip"), cross = el.querySelector(".cross");
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * W;
    const p = pts.reduce((a, c) => (Math.abs(x(c.t) - px) < Math.abs(x(a.t) - px) ? c : a));
    cross.setAttribute("x1", x(p.t)); cross.setAttribute("x2", x(p.t)); cross.setAttribute("visibility", "visible");
    tip.hidden = false; tip.innerHTML = html(p);
    const left = x(p.t) / W * box.width;
    tip.style.left = `${Math.max(0, left > box.width / 2 ? left - tip.offsetWidth - 12 : left + 12)}px`;
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); });
}

// ------------------------------------------------------------------ timeframe
async function loadView() {
  const asOf = state.latest?.as_of, m = state.mins, seq = ++state.viewSeq;
  press($("times"), (b) => Number(b.dataset.m) === m);
  renderBadge();
  let view = state.latest?.sensors || [], label = `Measured at ${fmtTime(asOf)}`;
  if (m < 0 && asOf) {
    const ts = addMin(asOf, m);
    view = (await api(`/history?ts=${ts}`)).sensors; label = `Measured at ${fmtTime(ts)}`;
  } else if (m > 0) {
    const f = await api(`/forecast?horizon=${m}`);
    view = f.items || []; label = f.available ? `XGBoost forecast for ${fmtTime(f.target_ts)}` : "Forecast not available yet";
  }
  if (seq !== state.viewSeq) return;
  state.view = view;
  $("view-label").textContent = label;
  renderMap(); renderTable();
}

// ------------------------------------------------------------------ alerts
function alertHtml(x) {
  const when = new Date(Number(String(x.sk).split("#")[0])).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `<li><i class="dot ${lv(x.severity)}"></i><div><div class="when"><b>${LEVEL_LABEL[lv(x.severity)]}</b> · ${esc(when)}</div><p>${esc(x.message)}</p></div></li>`;
}
function renderAlerts() {
  const none = `<li class="muted">No alerts.</li>`;
  $("top-alerts").innerHTML = state.alerts.slice(0, 3).map(alertHtml).join("") || none;
  $("alerts-list").innerHTML = state.alerts.filter((a) => state.alertFilter === "all" || a.severity === state.alertFilter).map(alertHtml).join("") || none;
}

// ------------------------------------------------------------------ assistant
// Small Markdown subset for replies. Everything is escaped before any tag is added.
function markdown(src) {
  const inline = (s) => esc(s).replace(/&lt;br ?\/?&gt;/g, "<br>").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\*([^*\s][^*]*)\*/g, "<i>$1</i>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const isItem = (s) => /^([-*•]|\d+\.)\s/.test(s.trim()), out = [], lines = String(src ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s) continue;
    const block = [];
    if (s.startsWith("|")) {
      for (; i < lines.length && lines[i].trim().startsWith("|"); i++) block.push(lines[i].trim().replace(/^\||\|$/g, "").split("|"));
      i--;
      const rows = block.filter((r) => !r.every((c) => /^[\s:-]+$/.test(c)));
      out.push(`<div class="tbl"><table>${rows.map((r, k) => `<tr>${r.map((c) => (k ? `<td>${inline(c.trim())}</td>` : `<th>${inline(c.trim())}</th>`)).join("")}</tr>`).join("")}</table></div>`);
    } else if (isItem(s)) {
      for (; i < lines.length && isItem(lines[i]); i++) block.push(lines[i].trim().replace(/^([-*•]|\d+\.)\s+/, ""));
      i--;
      out.push(`<ul>${block.map((c) => `<li>${inline(c)}</li>`).join("")}</ul>`);
    } else out.push(`<p>${/^#+\s/.test(s) ? `<b>${inline(s.replace(/^#+\s/, ""))}</b>` : inline(s)}</p>`);
  }
  return out.join("");
}
function addMsg(role, html, tools) {
  const d = document.createElement("div"), log = $("chat-log");
  d.className = `msg ${role}`;
  d.innerHTML = html + (tools ? `<span class="tools">${esc(tools)}</span>` : "");
  log.appendChild(d); log.scrollTop = log.scrollHeight;
  return d;
}
const askBtn = document.querySelector("#chat-form button");
async function ask(msg) {
  if (!msg || askBtn.disabled) return;
  askBtn.disabled = true; $("chips").hidden = true;
  addMsg("user", esc(msg));
  const wait = addMsg("bot", "Checking the traffic data…");
  try {
    const r = await api("/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ message: msg, history: state.chat.slice(-6) }) });
    wait.remove();
    addMsg("bot", markdown(r.answer || r.error || "(no answer)"), r.tool_calls?.length ? `Data used: ${r.tool_calls.map((t) => `${t.name}(${JSON.stringify(t.args)})`).join(", ")}` : "");
    state.chat.push({ role: "user", content: msg }, { role: "assistant", content: r.answer || "" });
  } catch (err) {
    wait.remove(); addMsg("bot", `<p>The assistant could not answer (${esc(err.message)}). Try again in a minute.</p>`);
  } finally { askBtn.disabled = false; }
}

// ------------------------------------------------------------------ refresh loop
async function refresh() {
  try {
    state.latest = await api("/latest");
    state.tick = state.latest.tick_seconds || CFG.tickSeconds || 300;
    $("as-of").textContent = (state.latest.as_of || "–").replace("T", " ").slice(0, 16);
    if (!state.selected) state.selected = [...state.latest.sensors].sort(byDelay)[0]?.sensor_id || null;
    renderOverview();
    await Promise.all([loadView(), loadTrend(), api("/alerts?limit=50").then((a) => { state.alerts = a.alerts; renderAlerts(); })]);
    if (timed()) renderDetail();
    showError(null);
  } catch (err) { showError(err); }
  clearTimeout(state.timer);
  state.timer = setTimeout(refresh, Math.max(5, Math.min(state.tick, 60)) * 1000);
}
async function init() {
  if (!API && CFG.mode !== "local") { showError(new Error("config.js has no apiBase: run python tasks.py deploy")); return; }
  try {
    const s = await api("/sensors");
    state.meta = Object.fromEntries(s.sensors.map((m) => [m.sensor_id, m]));
  } catch (err) { showError(err); setTimeout(init, 10000); return; }
  fitMap();
  api("/model").then(({ model: m }) => {
    $("model-info").innerHTML = m ? `XGBoost, mean test error<br>${Object.entries(m.mae).map(([h, v]) => `+${esc(h)} min: ${Number(v).toFixed(2)} mph`).join("<br>")}` : "Historical average (no model published)";
  }).catch(() => {});
  refresh();
}

$("map-legend").innerHTML = LEVELS.map((l) => `<span><i class="dot ${l}"></i>${LEVEL_LABEL[l]}</span>`).join("") + `<span><i class="ring"></i>Synthetic incident</span>`;
$("times").innerHTML = TIMES.map((m) => `<button type="button" data-m="${m}" aria-pressed="${m === 0}">${m === 0 ? "Now" : `${m > 0 ? "+" : "−"}${Math.abs(m)} min`}</button>`).join("");
$("chips").innerHTML = QUESTIONS.map((q) => `<button type="button">${q}</button>`).join("");
const onButton = (id, fn) => $(id).addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) fn(b); });
onButton("times", (b) => { state.mins = Number(b.dataset.m); loadView().catch(showError); });
onButton("filter", (b) => { state.filter = b.dataset.f; press($("filter"), (o) => o === b); renderTable(); });
onButton("alert-filter", (b) => { state.alertFilter = b.dataset.f; press($("alert-filter"), (o) => o === b); renderAlerts(); });
onButton("top-roads", (b) => { state.selected = b.dataset.sid; state.mins = 0; location.hash = "map"; loadView().catch(showError); });
onButton("chips", (b) => ask(b.textContent));
$("search").addEventListener("input", renderTable);
document.querySelector("#roads tbody").addEventListener("click", (e) => { const r = e.target.closest("tr[data-sid]"); if (r) selectSensor(r.dataset.sid); });
$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("chat-input").value.trim();
  if (v && !askBtn.disabled) { $("chat-input").value = ""; ask(v); }
});
$("theme").addEventListener("click", () => {
  const root = document.documentElement;
  root.dataset.theme = isDark() ? "light" : "dark";
  try { localStorage.setItem("theme", root.dataset.theme); } catch (e) { /* storage blocked */ }
  renderMap();
});
let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (timed()) renderDetail(); else if (state.page === "overview" && state.trend) drawTrend(); }, 250); });
window.addEventListener("hashchange", route);
// ?t=0..3 opens the map on now / +15 / +30 / +60 min
const t0 = [0, 15, 30, 60][new URLSearchParams(location.search).get("t") ?? -1];
if (t0 !== undefined) { state.mins = t0; if (!location.hash) location.hash = "map"; }
addMsg("bot", "<p>Ask me about current congestion, the next hour, or traffic history. I answer from the pipeline's data.</p>");
route();
init();
