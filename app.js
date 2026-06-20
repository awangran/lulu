/* lulu — a walk explorer for Chinese cities.
 * Pink breadcrumb trail + per-district exploration, saved pins, fog of war.
 * Open source: Leaflet + OpenStreetMap data + CARTO basemaps. Offline-friendly.
 */
"use strict";

// ---- tunables -------------------------------------------------------------
const CELL_LAT = 0.00045;      // ~50 m exploration cell
const CELL_LNG = 0.00059;
const MIN_MOVE_M = 5;          // jitter filter for the trail
const MAX_ACC_M = 65;          // ignore fixes worse than this for the trail
const GAP_SPLIT_M = 70;        // new trail segment after a jump this big
const FOG_MAX = 0.45;          // mist over a never-visited district (keeps map readable)

// Cities you can track. Beijing + Tianjin ship offline; the rest are fetched
// from Aliyun DataV on demand and cached on your device.
const CITY_CATALOG = [
  { adcode: "110000", en: "Beijing",   zh: "北京",   center: [39.9042, 116.4074], bundled: true },
  { adcode: "120000", en: "Tianjin",   zh: "天津",   center: [39.0842, 117.2009], bundled: true },
  { adcode: "310000", en: "Shanghai",  zh: "上海",   center: [31.2304, 121.4737] },
  { adcode: "440100", en: "Guangzhou", zh: "广州",   center: [23.1291, 113.2644] },
  { adcode: "440300", en: "Shenzhen",  zh: "深圳",   center: [22.5431, 114.0579] },
  { adcode: "330100", en: "Hangzhou",  zh: "杭州",   center: [30.2741, 120.1551] },
  { adcode: "510100", en: "Chengdu",   zh: "成都",   center: [30.5728, 104.0668] },
  { adcode: "500000", en: "Chongqing", zh: "重庆",   center: [29.5630, 106.5516] },
  { adcode: "610100", en: "Xi'an",     zh: "西安",   center: [34.3416, 108.9398] },
  { adcode: "420100", en: "Wuhan",     zh: "武汉",   center: [30.5928, 114.3055] },
  { adcode: "320100", en: "Nanjing",   zh: "南京",   center: [32.0603, 118.7969] },
  { adcode: "320500", en: "Suzhou",    zh: "苏州",   center: [31.2989, 120.5853] },
  { adcode: "370200", en: "Qingdao",   zh: "青岛",   center: [36.0671, 120.3826] },
  { adcode: "210100", en: "Shenyang",  zh: "沈阳",   center: [41.8057, 123.4315] },
  { adcode: "230100", en: "Harbin",    zh: "哈尔滨", center: [45.8038, 126.5340] },
];
const catalogOf = (adcode) => CITY_CATALOG.find((c) => c.adcode === adcode);

const BASEMAPS = {
  voyager: { name: "Cute", path: "rastertiles/voyager" },
  light:   { name: "Minimal", path: "light_all" },
  dark:    { name: "Dark", path: "dark_all" },
};

// ---- IndexedDB key/value --------------------------------------------------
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
      const out = fn(t.objectStore("kv"));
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
const R = 6371000, toRad = (d) => d * Math.PI / 180;
function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
  const s = Math.sin(dLat/2)**2 + Math.cos(toRad(a[0]))*Math.cos(toRad(b[0]))*Math.sin(dLng/2)**2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const cellKey = (lat, lng) => Math.floor(lat/CELL_LAT) + "_" + Math.floor(lng/CELL_LNG);
const cellAreaM2 = (lat) => (CELL_LAT*111320) * (CELL_LNG*111320*Math.cos(toRad(lat)));
function pipRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj-xi)*(lat-yi)/(yj-yi) + xi)) inside = !inside;
  }
  return inside;
}

// ---- city + district model ------------------------------------------------
const cities = {};      // adcode -> { meta, fc, districts:[{name,name_en,polys,bbox,areaM2,exploredM2,adcode}] }
let districtsFlat = []; // across all loaded cities

function buildCity(adcode, fc) {
  const list = [];
  for (const f of fc.features) {
    const polys = f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : [f.geometry.coordinates];
    let minx = 180, miny = 90, maxx = -180, maxy = -90, areaM2 = 0;
    for (const poly of polys) {
      const k = Math.cos(toRad(poly[0][0][1])) * 111320, m = 111320;
      poly.forEach((ring, ri) => {
        let s = 0;
        for (let i = 0; i < ring.length - 1; i++) {
          s += (ring[i][0]*k)*(ring[i+1][1]*m) - (ring[i+1][0]*k)*(ring[i][1]*m);
          if (ri === 0) {
            minx = Math.min(minx, ring[i][0]); maxx = Math.max(maxx, ring[i][0]);
            miny = Math.min(miny, ring[i][1]); maxy = Math.max(maxy, ring[i][1]);
          }
        }
        areaM2 += (ri === 0 ? 1 : -1) * Math.abs(s/2);
      });
    }
    list.push({ name: f.properties.name, name_en: f.properties.name_en || f.properties.name,
      polys, bbox: [minx, miny, maxx, maxy], areaM2, exploredM2: 0, adcode });
  }
  cities[adcode] = { meta: catalogOf(adcode) || { adcode, en: adcode, zh: adcode }, fc, districts: list };
  districtsFlat = Object.values(cities).flatMap((c) => c.districts);
}

const gcjConvert = (c) => (typeof c[0] === "number") ? GCJ.gcj02ToWgs84(c[0], c[1]) : c.map(gcjConvert);

async function loadCityGeo(adcode) {
  const meta = catalogOf(adcode);
  if (meta && meta.bundled) return fetch(`./data/cities/${adcode}.json`).then((r) => r.json());
  const cached = await DB.get("city:" + adcode);
  if (cached) return cached;
  // fetch raw GCJ-02 from DataV and convert in-browser, then cache
  const raw = await fetch(`https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`).then((r) => r.json());
  const fc = { type: "FeatureCollection", features: raw.features.map((f) => ({
    type: "Feature",
    properties: { name: f.properties.name, name_en: f.properties.name },
    geometry: { type: f.geometry.type, coordinates: gcjConvert(f.geometry.coordinates) },
  })) };
  await DB.set("city:" + adcode, fc);
  return fc;
}

function districtOf(lng, lat) {
  for (const d of districtsFlat) {
    const b = d.bbox;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    for (const poly of d.polys) {
      if (pipRing(lng, lat, poly[0])) {
        let hole = false;
        for (let i = 1; i < poly.length; i++) if (pipRing(lng, lat, poly[i])) { hole = true; break; }
        if (!hole) return d;
      }
    }
  }
  return null;
}

// ---- persistent state -----------------------------------------------------
const state = {
  segments: [], cells: new Set(), distanceM: 0, exploredM2: 0,
  pins: [],
  correctChina: true, showDistricts: false, showFog: false,
  basemap: "voyager",
  cities: ["110000", "120000"], activeCity: "110000",
};
let dirty = false, saveTimer = null;
function markDirty() { dirty = true; if (!saveTimer) saveTimer = setTimeout(save, 4000); }
async function save() {
  saveTimer = null; if (!dirty) return; dirty = false;
  await DB.set("state", {
    segments: state.segments, cells: [...state.cells], distanceM: state.distanceM,
    pins: state.pins, correctChina: state.correctChina, showDistricts: state.showDistricts,
    showFog: state.showFog, basemap: state.basemap, cities: state.cities, activeCity: state.activeCity,
  });
}
async function loadState() {
  const s = await DB.get("state"); if (!s) return;
  Object.assign(state, {
    segments: s.segments || [], cells: new Set(s.cells || []), distanceM: s.distanceM || 0,
    pins: s.pins || [], correctChina: s.correctChina ?? true, showDistricts: s.showDistricts ?? false,
    showFog: s.showFog ?? false, basemap: s.basemap || "voyager",
    cities: s.cities && s.cities.length ? s.cities : ["110000", "120000"],
    activeCity: s.activeCity || "110000",
  });
}

// Derive all district exploration (and total explored area) from walked cells.
// Lets a newly-added city instantly reflect where you've already been.
function recomputeStats() {
  districtsFlat.forEach((d) => d.exploredM2 = 0);
  let total = 0;
  for (const key of state.cells) {
    const us = key.indexOf("_");
    const lat = (Number(key.slice(0, us)) + 0.5) * CELL_LAT;
    const lng = (Number(key.slice(us + 1)) + 0.5) * CELL_LNG;
    const a = cellAreaM2(lat); total += a;
    const d = districtOf(lng, lat); if (d) d.exploredM2 += a;
  }
  state.exploredM2 = total;
}

// ---- map ------------------------------------------------------------------
let map, tileLayer, trailGlow, trailLine, meDot, meAccuracy;
let fogLayer, outlineLayer, pinLayer;
let following = true, hasFix = false;

function tileUrl(key) {
  const r = L.Browser.retina ? "@2x" : "";
  return `https://{s}.basemaps.cartocdn.com/${BASEMAPS[key].path}/{z}/{x}/{y}${r}.png`;
}
function setBasemap(key) {
  state.basemap = key;
  if (tileLayer) map.removeLayer(tileLayer);
  tileLayer = L.tileLayer(tileUrl(key), {
    subdomains: "abcd", maxZoom: 20,
    attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
  }).addTo(map);
  tileLayer.bringToBack();
  markDirty();
}

function initMap() {
  map = L.map("map", { zoomControl: false, attributionControl: true, zoomSnap: 0.5 })
    .setView(catalogOf(state.activeCity).center, 15);
  L.control.zoom({ position: "topright" }).addTo(map);
  map.createPane("fog"); map.getPane("fog").style.zIndex = 350; // below trail, above tiles

  setBasemap(state.basemap);
  fogLayer = L.layerGroup([], { pane: "fog" });
  outlineLayer = L.geoJSON(null, { style: { color: "#ff5fa2", weight: 1, opacity: 0.5, fill: false, dashArray: "4 4" } });
  pinLayer = L.layerGroup().addTo(map);

  trailGlow = L.polyline([], { color: "#ffb6d5", weight: 13, opacity: 0.45, lineCap: "round", lineJoin: "round" }).addTo(map);
  trailLine = L.polyline([], { color: "#ff5fa2", weight: 5, opacity: 0.95, lineCap: "round", lineJoin: "round" }).addTo(map);

  map.on("dragstart", () => { following = false; updateFollowBtn(); });
}

function redrawTrail() { trailGlow.setLatLngs(state.segments); trailLine.setLatLngs(state.segments); }

// ---- positioning ----------------------------------------------------------
let watchId = null;
function onPosition(pos) {
  const { latitude, longitude, accuracy } = pos.coords;
  let lat = latitude, lng = longitude;
  if (state.correctChina) { const w = GCJ.gcj02ToWgs84(longitude, latitude); lng = w[0]; lat = w[1]; }
  hasFix = true;
  setStatus(`GPS · ±${Math.round(accuracy)} m`);
  if (!meDot) {
    meAccuracy = L.circle([lat, lng], { radius: accuracy, color: "#ff5fa2", weight: 1, opacity: 0.4, fillColor: "#ff5fa2", fillOpacity: 0.08 }).addTo(map);
    meDot = L.circleMarker([lat, lng], { radius: 8, color: "#fff", weight: 3, fillColor: "#ff2e8b", fillOpacity: 1 }).addTo(map);
  } else { meDot.setLatLng([lat, lng]); meAccuracy.setLatLng([lat, lng]).setRadius(accuracy); }
  if (following) map.panTo([lat, lng], { animate: false });
  if (accuracy > MAX_ACC_M) return;
  recordPoint(lat, lng);
}

function recordPoint(lat, lng) {
  const pt = [lat, lng];
  let seg = state.segments[state.segments.length - 1];
  const last = seg && seg[seg.length - 1];
  if (last) {
    const d = haversine(last, pt);
    if (d < MIN_MOVE_M) { markExplored(lat, lng); return; }
    if (d > GAP_SPLIT_M) seg = null; else state.distanceM += d;
  }
  if (!seg) { seg = []; state.segments.push(seg); }
  seg.push(pt);
  markExplored(lat, lng);
  redrawTrail();
  scheduleRender();
  markDirty();
}

function markExplored(lat, lng) {
  const key = cellKey(lat, lng);
  if (state.cells.has(key)) return;
  state.cells.add(key);
  const a = cellAreaM2(lat);
  state.exploredM2 += a;
  const d = districtOf(lng, lat); if (d) d.exploredM2 += a;
  scheduleRender();
  markDirty();
}

// ---- batched rendering (battery friendly) ---------------------------------
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return; renderQueued = true;
  setTimeout(() => { renderQueued = false; renderStats(); if (state.showFog) updateFog(); }, 700);
}

// ---- fog of war -----------------------------------------------------------
function fogStyle(d) {
  if (!d) return { stroke: false, fillColor: "#2b2233", fillOpacity: FOG_MAX };
  const completion = d.areaM2 ? Math.min(1, d.exploredM2 / d.areaM2) : 0;
  // any district you've set foot in clears noticeably, then keeps clearing as you explore
  const reveal = d.exploredM2 > 0 ? Math.min(1, Math.max(0.5, Math.pow(completion, 0.3) * 1.2)) : 0;
  return { stroke: true, color: "#ff9ec9", weight: 1, opacity: 0.3,
    fillColor: "#2b2233", fillOpacity: FOG_MAX * (1 - reveal) };
}
function updateFog() {
  fogLayer.clearLayers();
  const c = cities[state.activeCity]; if (!c) return;
  const byName = Object.fromEntries(c.districts.map((d) => [d.name, d]));
  L.geoJSON(c.fc, { pane: "fog", style: (f) => fogStyle(byName[f.properties.name]) })
    .eachLayer((l) => fogLayer.addLayer(l));
}
function setFog(on) {
  state.showFog = on;
  if (on) { updateFog(); fogLayer.addTo(map); } else map.removeLayer(fogLayer);
  markDirty();
}

// ---- district outlines ----------------------------------------------------
function setOutlines(on) {
  state.showDistricts = on;
  outlineLayer.clearLayers();
  if (on) { outlineLayer.addData(cities[state.activeCity].fc); outlineLayer.addTo(map); }
  else map.removeLayer(outlineLayer);
  markDirty();
}

// ---- pins -----------------------------------------------------------------
const pinIcon = L.divIcon({ className: "pin", iconSize: [26, 34], iconAnchor: [13, 32],
  html: '<svg viewBox="0 0 26 34" width="26" height="34"><path d="M13 0C6 0 1 5 1 12c0 8 12 22 12 22s12-14 12-22C25 5 20 0 13 0z" fill="#ff2e8b" stroke="#fff" stroke-width="2"/><circle cx="13" cy="12" r="4.5" fill="#fff"/></svg>' });

function renderPins() {
  pinLayer.clearLayers();
  for (const p of state.pins) {
    L.marker([p.lat, p.lng], { icon: pinIcon })
      .bindPopup(`<b>${escapeHtml(p.name)}</b><br><button onclick="lulu.deletePin('${p.id}')" class="popdel">Delete pin</button>`)
      .addTo(pinLayer);
  }
}
function addPinHere() {
  let ll = meDot ? meDot.getLatLng() : map.getCenter();
  const name = prompt("Name this place:", "");
  if (name === null) return;
  state.pins.push({ id: String(Date.now()), lat: ll.lat, lng: ll.lng, name: name || "Saved place", ts: Date.now() });
  renderPins(); renderStats(); dirty = true; save();
}
function deletePin(id) {
  state.pins = state.pins.filter((p) => p.id !== id);
  renderPins(); renderStats(); dirty = true; save(); map.closePopup();
}
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---- stats UI -------------------------------------------------------------
function renderStats() {
  const c = cities[state.activeCity];
  document.getElementById("city-name").textContent = c.meta.en;
  document.getElementById("stat-distance").textContent = (state.distanceM / 1000).toFixed(2) + " km";
  document.getElementById("stat-area").textContent = (state.exploredM2 / 1e6).toFixed(2) + " km²";

  const rows = c.districts.map((d) => ({ d, pct: d.areaM2 ? d.exploredM2 / d.areaM2 * 100 : 0 }))
    .filter((r) => r.d.exploredM2 > 0).sort((a, b) => b.d.exploredM2 - a.d.exploredM2);
  const list = document.getElementById("district-list");
  list.innerHTML = rows.length ? rows.map(({ d, pct }) => `
    <div class="drow"><div class="dhead"><span>${d.name_en} <span class="cn">${d.name}</span></span>
      <span class="pct">${pct < 0.01 ? "&lt;0.01" : pct.toFixed(2)}%</span></div>
      <div class="bar"><i style="width:${Math.min(100, Math.max(1.5, pct))}%"></i></div>
      <div class="sub">${(d.exploredM2/1e6).toFixed(3)} km² of ${(d.areaM2/1e6).toFixed(0)} km²</div></div>`).join("")
    : `<p class="hint">Walk around ${c.meta.en} — districts you explore appear here.</p>`;

  renderCityChips();
  renderPinList();
}

function renderCityChips() {
  const wrap = document.getElementById("city-chips");
  wrap.innerHTML = state.cities.map((ad) => {
    const m = catalogOf(ad) || { en: ad };
    return `<button class="chip ${ad === state.activeCity ? "on" : ""}" data-city="${ad}">${m.en}</button>`;
  }).join("") + '<button class="chip add" id="chip-add">+ Add</button>';
  wrap.querySelectorAll("[data-city]").forEach((b) => b.onclick = () => switchCity(b.dataset.city));
  document.getElementById("chip-add").onclick = openCityPicker;
}

function renderPinList() {
  const el = document.getElementById("pin-list");
  if (!state.pins.length) { el.innerHTML = '<p class="hint">No saved places yet. Tap 📍 while walking.</p>'; return; }
  el.innerHTML = state.pins.slice().reverse().map((p) => `
    <div class="pinrow"><span>📍 ${escapeHtml(p.name)}</span>
      <span><button data-go="${p.id}" class="link">show</button>
      <button data-del="${p.id}" class="link del">delete</button></span></div>`).join("");
  el.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => {
    const p = state.pins.find((x) => x.id === b.dataset.go);
    if (p) { map.setView([p.lat, p.lng], 17); document.getElementById("panel").classList.remove("open"); }
  });
  el.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => deletePin(b.dataset.del));
}

// ---- city switching + adding ----------------------------------------------
async function ensureCityLoaded(adcode) {
  if (cities[adcode]) return;
  const fc = await loadCityGeo(adcode);
  buildCity(adcode, fc);
}
async function switchCity(adcode) {
  state.activeCity = adcode;
  await ensureCityLoaded(adcode);
  if (state.showFog) updateFog();
  if (state.showDistricts) setOutlines(true);
  const m = catalogOf(adcode); if (m) { following = false; updateFollowBtn(); map.setView(m.center, 12); }
  renderStats(); markDirty();
}
function openCityPicker() {
  const avail = CITY_CATALOG.filter((c) => !state.cities.includes(c.adcode));
  const box = document.getElementById("city-picker");
  box.innerHTML = `<div class="picker-head">Add a city <button id="picker-x" class="link">close</button></div>` +
    (avail.length ? avail.map((c) => `<button class="cityopt" data-add="${c.adcode}">${c.en} <span class="cn">${c.zh}</span></button>`).join("")
      : "<p class='hint'>All built-in cities added.</p>");
  box.classList.add("open");
  document.getElementById("picker-x").onclick = () => box.classList.remove("open");
  box.querySelectorAll("[data-add]").forEach((b) => b.onclick = () => addCity(b.dataset.add));
}
async function addCity(adcode) {
  const box = document.getElementById("city-picker");
  box.innerHTML = `<p class="hint">Downloading ${catalogOf(adcode).en}…</p>`;
  try {
    await ensureCityLoaded(adcode);
    state.cities.push(adcode);
    recomputeStats();          // reflect any walking already done there
    box.classList.remove("open");
    await switchCity(adcode);
    dirty = true; save();
  } catch (e) {
    box.innerHTML = `<p class="hint">Couldn't download that city (need internet the first time). <button class="link" id="picker-x2">close</button></p>`;
    document.getElementById("picker-x2").onclick = () => box.classList.remove("open");
  }
}

// ---- controls -------------------------------------------------------------
function setStatus(t) { document.getElementById("status").textContent = t; }
function updateFollowBtn() { document.getElementById("btn-recenter").classList.toggle("active", following); }

let wakeLock = null;
async function requestWakeLock() {
  try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); } catch {}
}
function onGeoError(e) {
  if (e.code === 1) {
    setStatus("⚠︎ Location blocked — see help"); stopTracking();
    alert("iPhone is blocking location for this app.\n\nFix it:\n1. Settings → Privacy & Security → Location Services → ON\n2. In that list tap Safari Websites (and “lulu”) → “While Using” → Precise Location ON\n3. Reopen lulu and tap ▶ Walk again.\n\niOS only asks once, so if you tapped “Don’t Allow” before, the steps above are the only way back.");
  } else if (e.code === 2) setStatus("GPS unavailable — try open sky");
  else if (e.code === 3) setStatus("GPS slow… still trying");
  else setStatus("GPS error: " + e.message);
}
function startTracking() {
  if (watchId !== null) return;
  setStatus("GPS · searching…");
  watchId = navigator.geolocation.watchPosition(onPosition, onGeoError,
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  requestWakeLock(); following = true; updateFollowBtn();
  const b = document.getElementById("btn-track"); b.textContent = "⏸ Pause"; b.classList.add("tracking");
}
function stopTracking() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  setStatus("Paused");
  const b = document.getElementById("btn-track"); b.textContent = "▶ Walk"; b.classList.remove("tracking");
  save();
}

function wireUI() {
  document.getElementById("btn-track").onclick = () => (watchId === null ? startTracking() : stopTracking());
  document.getElementById("btn-recenter").onclick = () => {
    following = true; updateFollowBtn();
    if (meDot) map.setView(meDot.getLatLng(), Math.max(map.getZoom(), 16));
  };
  document.getElementById("btn-pin").onclick = addPinHere;
  document.getElementById("btn-stats").onclick = () => document.getElementById("panel").classList.toggle("open");
  document.getElementById("btn-close-panel").onclick = () => document.getElementById("panel").classList.remove("open");

  const bind = (id, key, fn) => {
    const el = document.getElementById(id); el.checked = state[key];
    el.onchange = () => fn(el.checked);
  };
  bind("opt-china", "correctChina", (v) => { state.correctChina = v; markDirty(); });
  bind("opt-fog", "showFog", setFog);
  bind("opt-districts", "showDistricts", setOutlines);

  const sel = document.getElementById("opt-basemap"); sel.value = state.basemap;
  sel.onchange = () => setBasemap(sel.value);

  document.getElementById("btn-clear").onclick = async () => {
    if (!confirm("Erase your whole walked trail and exploration progress? (Saved pins are kept.)")) return;
    state.segments = []; state.cells = new Set(); state.distanceM = 0; state.exploredM2 = 0;
    districtsFlat.forEach((d) => d.exploredM2 = 0);
    redrawTrail(); if (state.showFog) updateFog(); renderStats(); dirty = true; await save();
  };
}

// expose for popup buttons
window.lulu = { deletePin };

// ---- boot -----------------------------------------------------------------
async function main() {
  await loadState();
  initMap();
  for (const ad of state.cities) { try { await ensureCityLoaded(ad); } catch {} }
  if (!cities[state.activeCity]) state.activeCity = Object.keys(cities)[0] || "110000";
  recomputeStats();
  redrawTrail(); renderPins();
  if (state.showFog) setFog(true);
  if (state.showDistricts) setOutlines(true);
  wireUI(); renderStats();
  setStatus("Tap ▶ Walk to start");

  window.addEventListener("beforeunload", () => { if (dirty) save(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
    else if (watchId !== null && !wakeLock) requestWakeLock();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
}
main();
