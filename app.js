/* lulu — a Beijing walk explorer.
 * Pink breadcrumb trail of where you've walked + per-district exploration %.
 * All open source: Leaflet + OpenStreetMap. Offline-friendly via service worker.
 */
"use strict";

// ---- tunables -------------------------------------------------------------
const CELL_LAT = 0.00045;      // ~50 m exploration cell (latitude step)
const CELL_LNG = 0.00059;      // ~50 m at Beijing's latitude (longitude step)
const MIN_MOVE_M = 5;          // ignore jitter: only record after moving this far
const MAX_ACC_M = 65;          // ignore fixes worse than this for the trail
const GAP_SPLIT_M = 70;        // start a new trail segment after a jump this big
const BEIJING = [39.9042, 116.4074]; // Tiananmen, WGS-84

// ---- tiny IndexedDB key/value store --------------------------------------
const DB = (() => {
  let p;
  const open = () => (p ||= new Promise((res, rej) => {
    const r = indexedDB.open("lulu", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("kv", mode);
      const s = t.objectStore("kv");
      const out = fn(s);
      t.oncomplete = () => res(out && out.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: (k) => tx("readonly", (s) => s.get(k)),
    set: (k, v) => tx("readwrite", (s) => s.put(v, k)),
  };
})();

// ---- geo helpers ----------------------------------------------------------
const R = 6371000;
const toRad = (d) => d * Math.PI / 180;
function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
  const s = Math.sin(dLat/2)**2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const cellKey = (lat, lng) =>
  Math.floor(lat / CELL_LAT) + "_" + Math.floor(lng / CELL_LNG);
function cellAreaM2(lat) {
  return (CELL_LAT * 111320) * (CELL_LNG * 111320 * Math.cos(toRad(lat)));
}
// ray-casting point-in-ring on [lng,lat] coords
function pipRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) &&
        (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

// ---- districts ------------------------------------------------------------
const districts = []; // {name, name_en, polys:[[outer,...holes]], bbox, areaM2, exploredM2}
async function loadDistricts() {
  const fc = await fetch("./data/beijing-districts.json").then((r) => r.json());
  for (const f of fc.features) {
    const polys = f.geometry.type === "MultiPolygon"
      ? f.geometry.coordinates : [f.geometry.coordinates];
    let minx = 180, miny = 90, maxx = -180, maxy = -90, areaM2 = 0;
    for (const poly of polys) {
      const lat0 = poly[0][0][1];
      const k = Math.cos(toRad(lat0)) * 111320, m = 111320;
      poly.forEach((ring, ri) => {
        let s = 0;
        for (let i = 0; i < ring.length - 1; i++) {
          s += (ring[i][0]*k)*(ring[i+1][1]*m) - (ring[i+1][0]*k)*(ring[i][1]*m);
          if (ri === 0) {
            minx = Math.min(minx, ring[i][0]); maxx = Math.max(maxx, ring[i][0]);
            miny = Math.min(miny, ring[i][1]); maxy = Math.max(maxy, ring[i][1]);
          }
        }
        areaM2 += (ri === 0 ? 1 : -1) * Math.abs(s / 2);
      });
    }
    districts.push({
      name: f.properties.name, name_en: f.properties.name_en,
      polys, bbox: [minx, miny, maxx, maxy], areaM2, exploredM2: 0,
    });
  }
}
function districtOf(lng, lat) {
  for (let d = 0; d < districts.length; d++) {
    const b = districts[d].bbox;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    for (const poly of districts[d].polys) {
      if (pipRing(lng, lat, poly[0])) {
        let hole = false;
        for (let i = 1; i < poly.length; i++)
          if (pipRing(lng, lat, poly[i])) { hole = true; break; }
        if (!hole) return d;
      }
    }
  }
  return -1;
}

// ---- persistent state -----------------------------------------------------
const state = {
  segments: [],        // [[ [lat,lng], ... ], ...]
  cells: new Set(),    // explored cell keys
  distanceM: 0,
  exploredM2: 0,
  correctChina: true,  // GCJ-02 -> WGS-84 correction
  showDistricts: false,
};
let dirty = false, saveTimer = null;
function markDirty() {
  dirty = true;
  if (!saveTimer) saveTimer = setTimeout(save, 4000);
}
async function save() {
  saveTimer = null; if (!dirty) return; dirty = false;
  await DB.set("state", {
    segments: state.segments,
    cells: [...state.cells],
    distanceM: state.distanceM,
    exploredM2: state.exploredM2,
    districtExplored: districts.map((d) => d.exploredM2),
    correctChina: state.correctChina,
    showDistricts: state.showDistricts,
  });
}
async function load() {
  const s = await DB.get("state");
  if (!s) return;
  state.segments = s.segments || [];
  state.cells = new Set(s.cells || []);
  state.distanceM = s.distanceM || 0;
  state.exploredM2 = s.exploredM2 || 0;
  state.correctChina = s.correctChina ?? true;
  state.showDistricts = s.showDistricts ?? false;
  (s.districtExplored || []).forEach((m2, i) => { if (districts[i]) districts[i].exploredM2 = m2; });
}

// ---- map ------------------------------------------------------------------
let map, trailGlow, trailLine, meDot, meAccuracy, districtLayer;
let following = true, hasFix = false;

function initMap() {
  map = L.map("map", { zoomControl: false, attributionControl: true })
    .setView(BEIJING, 15);
  L.control.zoom({ position: "topright" }).addTo(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  trailGlow = L.polyline([], { color: "#ffb6d5", weight: 13, opacity: 0.45,
    lineCap: "round", lineJoin: "round" }).addTo(map);
  trailLine = L.polyline([], { color: "#ff5fa2", weight: 5, opacity: 0.95,
    lineCap: "round", lineJoin: "round" }).addTo(map);

  districtLayer = L.geoJSON(null, { style: {
    color: "#ff5fa2", weight: 1, opacity: 0.5, fill: false, dashArray: "4 4" } });

  // stop auto-follow when the user drags the map
  map.on("dragstart", () => { following = false; updateFollowBtn(); });
}

function redrawTrail() {
  trailGlow.setLatLngs(state.segments);
  trailLine.setLatLngs(state.segments);
}

// ---- positioning ----------------------------------------------------------
let watchId = null;

function onPosition(pos) {
  const { latitude, longitude, accuracy } = pos.coords;
  let lat = latitude, lng = longitude;
  if (state.correctChina) {
    const w = GCJ.gcj02ToWgs84(longitude, latitude);
    lng = w[0]; lat = w[1];
  }
  hasFix = true;
  setStatus(`GPS · ±${Math.round(accuracy)} m`);

  // marker + accuracy ring
  if (!meDot) {
    meAccuracy = L.circle([lat, lng], { radius: accuracy, color: "#ff5fa2",
      weight: 1, opacity: 0.4, fillColor: "#ff5fa2", fillOpacity: 0.08 }).addTo(map);
    meDot = L.circleMarker([lat, lng], { radius: 8, color: "#fff", weight: 3,
      fillColor: "#ff2e8b", fillOpacity: 1 }).addTo(map);
  } else {
    meDot.setLatLng([lat, lng]);
    meAccuracy.setLatLng([lat, lng]).setRadius(accuracy);
  }
  if (following) map.setView([lat, lng], Math.max(map.getZoom(), 16), { animate: true });

  if (accuracy > MAX_ACC_M) return; // too fuzzy to trust for the trail
  recordPoint(lat, lng);
}

function recordPoint(lat, lng) {
  const pt = [lat, lng];
  let seg = state.segments[state.segments.length - 1];
  const last = seg && seg[seg.length - 1];
  if (last) {
    const d = haversine(last, pt);
    if (d < MIN_MOVE_M) { markExplored(lat, lng); return; } // still count the cell
    if (d > GAP_SPLIT_M) { seg = null; }                    // teleport -> new segment
    else state.distanceM += d;
  }
  if (!seg) { seg = []; state.segments.push(seg); }
  seg.push(pt);
  markExplored(lat, lng);
  redrawTrail();
  renderStats();
  markDirty();
}

function markExplored(lat, lng) {
  const key = cellKey(lat, lng);
  if (state.cells.has(key)) return;
  state.cells.add(key);
  const a = cellAreaM2(lat);
  state.exploredM2 += a;
  const d = districtOf(lng, lat);
  if (d >= 0) districts[d].exploredM2 += a;
  renderStats();
  markDirty();
}

// ---- stats UI -------------------------------------------------------------
function renderStats() {
  document.getElementById("stat-distance").textContent =
    (state.distanceM / 1000).toFixed(2) + " km";
  document.getElementById("stat-area").textContent =
    (state.exploredM2 / 1e6).toFixed(3) + " km²";

  const rows = districts
    .map((d) => ({ d, pct: d.areaM2 ? (d.exploredM2 / d.areaM2) * 100 : 0 }))
    .filter((r) => r.d.exploredM2 > 0)
    .sort((a, b) => b.d.exploredM2 - a.d.exploredM2);

  const list = document.getElementById("district-list");
  if (!rows.length) {
    list.innerHTML = '<p class="hint">Start walking — districts you explore will appear here.</p>';
    return;
  }
  list.innerHTML = rows.map(({ d, pct }) => `
    <div class="drow">
      <div class="dhead"><span>${d.name_en} <span class="cn">${d.name}</span></span>
        <span class="pct">${pct < 0.01 ? "&lt;0.01" : pct.toFixed(2)}%</span></div>
      <div class="bar"><i style="width:${Math.min(100, Math.max(1.5, pct))}%"></i></div>
      <div class="sub">${(d.exploredM2 / 1e6).toFixed(3)} km² of ${(d.areaM2 / 1e6).toFixed(0)} km²</div>
    </div>`).join("");
}

// ---- controls -------------------------------------------------------------
function setStatus(t) { document.getElementById("status").textContent = t; }
function updateFollowBtn() {
  document.getElementById("btn-recenter").classList.toggle("active", following);
}

let wakeLock = null;
async function requestWakeLock() {
  try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); }
  catch { /* ignore */ }
}

function onGeoError(e) {
  if (e.code === 1) { // PERMISSION_DENIED
    setStatus("⚠︎ Location blocked — tap ▶ for help");
    stopTracking();
    alert(
      "iPhone is blocking location for this app.\n\n" +
      "Fix it:\n" +
      "1. Settings → Privacy & Security → Location Services → ON\n" +
      "2. In that list tap Safari Websites (and “lulu”) → “While Using” → Precise Location ON\n" +
      "3. Reopen lulu and tap ▶ Walk again.\n\n" +
      "iOS only asks once, so if you tapped “Don’t Allow” before, the steps above are the only way back."
    );
  } else if (e.code === 2) {
    setStatus("GPS unavailable — try open sky");
  } else if (e.code === 3) {
    setStatus("GPS slow… still trying");
  } else {
    setStatus("GPS error: " + e.message);
  }
}

function startTracking() {
  if (watchId !== null) return;
  setStatus("GPS · searching…");
  watchId = navigator.geolocation.watchPosition(onPosition, onGeoError,
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  requestWakeLock();
  following = true; updateFollowBtn();
  document.getElementById("btn-track").textContent = "⏸ Pause";
  document.getElementById("btn-track").classList.add("tracking");
}
function stopTracking() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  setStatus("Paused");
  document.getElementById("btn-track").textContent = "▶ Walk";
  document.getElementById("btn-track").classList.remove("tracking");
  save();
}

function toggleDistricts(on) {
  state.showDistricts = on;
  if (on) {
    districtLayer.clearLayers();
    fetch("./data/beijing-districts.json").then((r) => r.json())
      .then((fc) => { districtLayer.addData(fc); districtLayer.addTo(map); });
  } else {
    map.removeLayer(districtLayer);
  }
  markDirty();
}

function wireUI() {
  document.getElementById("btn-track").onclick = () =>
    (watchId === null ? startTracking() : stopTracking());
  document.getElementById("btn-recenter").onclick = () => {
    following = true; updateFollowBtn();
    if (meDot) map.setView(meDot.getLatLng(), Math.max(map.getZoom(), 16));
  };
  document.getElementById("btn-stats").onclick = () =>
    document.getElementById("panel").classList.toggle("open");
  document.getElementById("btn-close-panel").onclick = () =>
    document.getElementById("panel").classList.remove("open");

  const china = document.getElementById("opt-china");
  china.checked = state.correctChina;
  china.onchange = () => { state.correctChina = china.checked; markDirty(); };

  const dist = document.getElementById("opt-districts");
  dist.checked = state.showDistricts;
  dist.onchange = () => toggleDistricts(dist.checked);

  document.getElementById("btn-clear").onclick = async () => {
    if (!confirm("Erase your whole walked trail and exploration progress?")) return;
    state.segments = []; state.cells = new Set(); state.distanceM = 0; state.exploredM2 = 0;
    districts.forEach((d) => d.exploredM2 = 0);
    redrawTrail(); renderStats(); dirty = true; await save();
  };
}

// ---- boot -----------------------------------------------------------------
async function main() {
  initMap();
  await loadDistricts();
  await load();
  redrawTrail();
  renderStats();
  wireUI();
  if (state.showDistricts) toggleDistricts(true);
  setStatus("Tap ▶ Walk to start");

  window.addEventListener("beforeunload", () => { if (dirty) save(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
    else if (watchId !== null && !wakeLock) requestWakeLock();
  });

  if ("serviceWorker" in navigator)
    navigator.serviceWorker.register("./sw.js").catch(() => {});
}
main();
