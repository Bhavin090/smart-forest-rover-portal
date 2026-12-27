// =========================================================================
// SMART FOREST ROVER — MODERN MISSION CONTROL & DATA PORTAL (v5)
// Direct V36-V39 Integration for Node A V9.0 / Node B V8.0 / Node C V7.0
// =========================================================================

// CUSTOMIZE YOUR EXHIBITION / REPORT INFO HERE (No school/guide names)
const PROJECT_INFO = {
  title: "Smart Forest Rover — Survey & Tracking Report",
  subtitle: "Autonomous 3-Node ESP32 Forest Survey, Tree Census & Wildfire Alerting System",
  organization: "Smart Forest Rover Project Team",
  extraInfo: "Node A V9.0 | Node B V8.0 | Node C V7.0 (Direct UART Star + V36-V39)"
};

const STORAGE_KEY = "sfr_modern_portal_db_v4";
const THEME_KEY = "sfr_portal_theme_v4";
const DEFAULT_CENTER = [21.412836, 73.948600];

// =========================================================================
// DATABASE & SURVEY SESSION MANAGEMENT
// =========================================================================
let db = loadDB();
let activeSurveyFilter = "ALL"; // "ALL" or survey id
let pollTimer = null;
let simTimer = null;
let clockTimer = null;
let lastTreeCount = -1;
let lastDiagText = "";
let lastPirState = 0;
let currentAutoState = 0;
let lastSyncAt = null;
let lastApiLatencyMs = null;
let isRoverOnline = false;
let isSimulating = false;
let opSeconds = 0;
let selectedNodeKey = "A";
let boxSizeMeters = 20;
let exhibitionMode = new URLSearchParams(window.location.search).get("public") === "1";

const bypassState = { V30: 0, V31: 1, V32: 0, V33: 0, V34: 0 };
const mapFilters = { trees: true, route: true, waypoints: true, coverage: true, incidents: true, accuracy: true };
let liveTelemetry = {
  v0: 0, v1: 0, v2: 0, v4: 0, v5: "BOX 3x3m", v7: "", v8: 0, v9: "WAITING", v10: 214.5, v35: "NORMAL",
  v36: "", v37: "", v38: "", v39: ""
};
let hwNodeState = {
  hasV36: false, aOn: false, bOn: false, cOn: false, crcB: 0, crcC: 0,
  lastSeenA: null, lastSeenB: null, lastSeenC: null,
  hasV37: false, hwAvgDiam: null, hwConf: "--", hwRej: 0, hwDup: 0,
  hasV39: false, hwMode: "", hwGps: "--", hwImu: "--", hwMag: "--", hwUs: "--"
};
const seenHwFaultKeys = new Set();

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function defaultDB() {
  const sid = "S1";
  return {
    activeSurveyId: sid,
    surveys: [{ id: sid, name: "Survey #1", startedAt: todayISO(), opSeconds: 0 }],
    trees: [],
    gpsTrack: [],
    incidents: [],
    waypoints: [],
    home: { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] }
  };
}

function loadDB() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem("sfr_modern_portal_db_v2");
    if (raw) {
      const parsed = JSON.parse(raw);
      const base = defaultDB();
      const merged = Object.assign(base, parsed);
      if (!Array.isArray(merged.surveys) || !merged.surveys.length) merged.surveys = base.surveys;
      if (!merged.activeSurveyId) merged.activeSurveyId = merged.surveys[0].id;
      // Backfill surveyId on migrated v2 records
      (merged.trees || []).forEach(t => { if (!t.surveyId) t.surveyId = merged.activeSurveyId; if (!t.date) t.date = todayISO(); });
      (merged.gpsTrack || []).forEach(p => { if (!p.surveyId) p.surveyId = merged.activeSurveyId; });
      (merged.incidents || []).forEach(e => {
        if (!e.surveyId) e.surveyId = merged.activeSurveyId;
        if (!e.node) e.node = inferIncidentNode(e.type, e.details);
      });
      if (!Array.isArray(merged.waypoints)) merged.waypoints = [];
      if (!merged.home) merged.home = { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] };
      return merged;
    }
  } catch (e) {
    console.warn("Storage read failed:", e);
  }
  return defaultDB();
}

function saveDB() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch (e) {
    console.warn("Storage write failed:", e);
  }
  refreshAllViews();
}

function getActiveSurveyObj() {
  return db.surveys.find(s => s.id === db.activeSurveyId) || db.surveys[0];
}

function filterBySurvey(arr) {
  if (activeSurveyFilter === "ALL") return arr;
  return arr.filter(item => item.surveyId === activeSurveyFilter);
}

function surveyNameById(id) {
  const s = db.surveys.find(x => x.id === id);
  return s ? s.name : (id || "Survey #1");
}

function populateSurveyDropdown() {
  const sel = document.getElementById("surveySelect");
  if (!sel) return;
  const opts = [`<option value="ALL">All Surveys (${db.surveys.length})</option>`]
    .concat(db.surveys.map(s => `<option value="${s.id}">${s.name} (${s.startedAt})${s.id === db.activeSurveyId ? " ★" : ""}</option>`));
  sel.innerHTML = opts.join("");
  sel.value = activeSurveyFilter;
}

// =========================================================================
// THEME SWITCHER (DARK / LIGHT) & EXHIBITION MODE
// =========================================================================
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_KEY, theme);
  const btn = document.getElementById("btnTheme");
  if (btn) btn.innerHTML = theme === "light" ? "&#9790; Dark" : "&#9728; Light";
  refreshChartColors();
}

document.getElementById("btnTheme").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(cur === "dark" ? "light" : "dark");
});

function applyExhibitionMode() {
  const hideIds = ["controlDeck", "routeControls", "btnClearData", "btnAddDemoRow", "btnNewSurvey", "btnBackupJson", "btnRestoreJson"];
  hideIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", exhibitionMode);
  });
  const btn = document.getElementById("btnExhibition");
  if (btn) btn.textContent = exhibitionMode ? "Exit Exhibition" : "Exhibition Mode";
}
document.getElementById("btnExhibition").addEventListener("click", () => {
  exhibitionMode = !exhibitionMode;
  applyExhibitionMode();
});

// Expandable KPI Cards
document.querySelectorAll(".kpi-card.expandable").forEach(card => {
  const toggle = () => {
    const exp = card.classList.toggle("expanded");
    card.setAttribute("aria-expanded", String(exp));
  };
  card.addEventListener("click", toggle);
  card.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
});

// =========================================================================
// HAVERSINE DISTANCE, COVERAGE GRID & GPS ACCURACY ESTIMATES
// =========================================================================
function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeTrackDistance(trackArr) {
  let dist = 0;
  for (let i = 1; i < trackArr.length; i++) {
    const a = trackArr[i - 1], b = trackArr[i];
    if (typeof a.lat === "number" && typeof b.lat === "number") {
      const step = haversineMeters(a.lat, a.lon, b.lat, b.lon);
      if (step < 80) dist += step; // ignore wild GPS jumps
    }
  }
  return dist;
}

function estimateGpsAccuracy(sats) {
  const n = Number(sats || 0);
  if (n >= 12) return { meters: 2.0, label: "HIGH PRECISION", cls: "online" };
  if (n >= 8)  return { meters: 3.5, label: "3D LOCK (GOOD)", cls: "online" };
  if (n >= 4)  return { meters: 6.0, label: "3D LOCK (WEAK)", cls: "gold" };
  return { meters: 15.0, label: "NO FIX (<4 SATS)", cls: "offline" };
}

function computeCoverageGrid(trackArr, home, sizeM) {
  const cellsPerSide = 6; // 6x6 = 36 crisp grid cells
  const cellM = sizeM / cellsPerSide;
  const latPerM = 1 / 111111;
  const lonPerM = 1 / (111111 * Math.cos((home.lat * Math.PI) / 180));
  const halfM = sizeM / 2;
  const startLat = home.lat - halfM * latPerM;
  const startLon = home.lon - halfM * lonPerM;

  const visited = new Set();
  trackArr.forEach(p => {
    if (typeof p.lat !== "number" || typeof p.lon !== "number") return;
    const dy = (p.lat - startLat) / latPerM;
    const dx = (p.lon - startLon) / lonPerM;
    const r = Math.floor(dy / cellM);
    const c = Math.floor(dx / cellM);
    if (r >= 0 && r < cellsPerSide && c >= 0 && c < cellsPerSide) {
      visited.add(`${r},${c}`);
    }
  });

  const cells = [];
  for (let r = 0; r < cellsPerSide; r++) {
    for (let c = 0; c < cellsPerSide; c++) {
      const sLat = startLat + r * cellM * latPerM;
      const nLat = sLat + cellM * latPerM;
      const wLon = startLon + c * cellM * lonPerM;
      const eLon = wLon + cellM * lonPerM;
      cells.push({
        bounds: [[sLat, wLon], [nLat, eLon]],
        surveyed: visited.has(`${r},${c}`)
      });
    }
  }
  const total = cellsPerSide * cellsPerSide;
  const pct = Math.round((visited.size / total) * 100);
  return {
    cells,
    visitedCount: visited.size,
    totalCount: total,
    pct,
    outerBounds: [[startLat, startLon], [startLat + sizeM * latPerM, startLon + sizeM * lonPerM]]
  };
}

function formatOpTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// =========================================================================
// 360° ANIMATED SVG COMPASS
// =========================================================================
function degToCardinal(deg) {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function setCompass(deg) {
  const clean = ((Number(deg) || 0) % 360 + 360) % 360;
  document.getElementById("compassNeedle").style.transform = `rotate(${clean}deg)`;
  document.getElementById("kHeading").textContent = `${clean.toFixed(1)}\u00B0`;
  document.getElementById("kCardinal").textContent = degToCardinal(clean);
}

// =========================================================================
// B. ADVANCED LEAFLET SATELLITE & STREET GPS MAP
// =========================================================================
const satLayer = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, attribution: "Tiles &copy; Esri" }
);
const streetLayer = L.tileLayer(
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  { maxZoom: 20, attribution: "&copy; OpenStreetMap" }
);

const map = L.map("map", { center: DEFAULT_CENTER, zoom: 19, layers: [satLayer] });

const coverageLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const waypointLayer = L.layerGroup().addTo(map);
const treeLayer = L.layerGroup().addTo(map);
const incidentLayer = L.layerGroup().addTo(map);
const accuracyLayer = L.layerGroup().addTo(map);

const roverMarker = L.circleMarker(DEFAULT_CENTER, {
  radius: 9,
  color: "#ffffff",
  weight: 2.5,
  fillColor: "#10b981",
  fillOpacity: 0.96
}).addTo(map).bindPopup("<strong>Smart Forest Rover</strong><br>Live Position");

map.on("click", (e) => {
  const coord = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`;
  const inp = document.getElementById("v27Input");
  if (inp) inp.value = coord;
});

document.getElementById("btnSatMap").addEventListener("click", () => {
  if (map.hasLayer(streetLayer)) map.removeLayer(streetLayer);
  if (!map.hasLayer(satLayer)) map.addLayer(satLayer);
  document.getElementById("btnSatMap").classList.add("active");
  document.getElementById("btnStreetMap").classList.remove("active");
});

document.getElementById("btnStreetMap").addEventListener("click", () => {
  if (map.hasLayer(satLayer)) map.removeLayer(satLayer);
  if (!map.hasLayer(streetLayer)) map.addLayer(streetLayer);
  document.getElementById("btnStreetMap").classList.add("active");
  document.getElementById("btnSatMap").classList.remove("active");
});

document.getElementById("btnCenterRover").addEventListener("click", () => {
  map.setView(roverMarker.getLatLng(), 19);
});

document.getElementById("boxSizeSelect").addEventListener("change", (e) => {
  boxSizeMeters = Number(e.target.value) || 20;
  refreshAllViews();
});

// Layer filter chips
const filterMap = [
  ["fltTrees", "trees", treeLayer],
  ["fltRoute", "route", routeLayer],
  ["fltWaypoints", "waypoints", waypointLayer],
  ["fltCoverage", "coverage", coverageLayer],
  ["fltIncidents", "incidents", incidentLayer],
  ["fltAccuracy", "accuracy", accuracyLayer]
];
filterMap.forEach(([btnId, key, layer]) => {
  document.getElementById(btnId).addEventListener("click", (e) => {
    mapFilters[key] = !mapFilters[key];
    e.currentTarget.classList.toggle("active", mapFilters[key]);
    if (mapFilters[key]) map.addLayer(layer);
    else map.removeLayer(layer);
  });
});

function redrawMap() {
  const trees = filterBySurvey(db.trees);
  const track = filterBySurvey(db.gpsTrack);
  const incidents = filterBySurvey(db.incidents);

  // 1. Surveyed vs Unsurveyed Coverage Grid
  coverageLayer.clearLayers();
  const cov = computeCoverageGrid(track, db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] }, boxSizeMeters);
  L.rectangle(cov.outerBounds, {
    color: "#d6b66f",
    weight: 1.8,
    dashArray: "6 5",
    fill: false
  }).addTo(coverageLayer);

  cov.cells.forEach(cell => {
    L.rectangle(cell.bounds, {
      color: cell.surveyed ? "#10b981" : "rgba(148,163,184,0.35)",
      weight: 0.7,
      fillColor: cell.surveyed ? "#10b981" : "#64748b",
      fillOpacity: cell.surveyed ? 0.28 : 0.06
    }).addTo(coverageLayer);
  });

  // 2. Rover Route History Polyline
  routeLayer.clearLayers();
  const pts = track.filter(p => typeof p.lat === "number" && typeof p.lon === "number").map(p => [p.lat, p.lon]);
  if (pts.length > 1) {
    L.polyline(pts, { color: "#38bdf8", weight: 3.5, opacity: 0.92 }).addTo(routeLayer);
  }

  // 3. Home & Waypoint Pins
  waypointLayer.clearLayers();
  if (db.home) {
    L.circleMarker([db.home.lat, db.home.lon], {
      radius: 7,
      color: "#f3d999",
      weight: 2,
      fillColor: "#133a2a",
      fillOpacity: 1
    }).addTo(waypointLayer).bindPopup(`<strong>Home Origin</strong><br>${db.home.lat.toFixed(6)}, ${db.home.lon.toFixed(6)}`);
  }
  db.waypoints.forEach((wp, i) => {
    L.circleMarker([wp.lat, wp.lon], {
      radius: 6,
      color: "#ffffff",
      weight: 1.8,
      fillColor: "#0284c7",
      fillOpacity: 0.95
    }).addTo(waypointLayer).bindPopup(`<strong>Waypoint #${i + 1}</strong><br>${wp.lat.toFixed(6)}, ${wp.lon.toFixed(6)}`);
  });

  // 4. Color-Coded & Sized Individual Tree Markers
  treeLayer.clearLayers();
  trees.forEach(t => {
    if (typeof t.lat !== "number" || typeof t.lon !== "number") return;
    const d = Number(t.diameterCm || 0);
    const fill = d < 12 ? "#34d399" : (d <= 20 ? "#f59e0b" : "#ea580c");
    const rad = d < 12 ? 5.8 : (d <= 20 ? 7.2 : 8.6);
    L.circleMarker([t.lat, t.lon], {
      radius: rad,
      color: "#ffffff",
      weight: 1.6,
      fillColor: fill,
      fillOpacity: 0.94
    })
      .addTo(treeLayer)
      .bindPopup(
        `<strong>Tree #${t.treeNo}</strong> (${surveyNameById(t.surveyId)})<br>` +
        `Trunk Diameter: <b>${t.diameterCm} cm</b><br>` +
        `Coords: ${t.lat}, ${t.lon}<br><small>${t.timestamp}</small>`
      );
  });

  // 5. Safety & PIR Incident Markers on Map
  incidentLayer.clearLayers();
  incidents.forEach(e => {
    if (typeof e.lat !== "number" || typeof e.lon !== "number") return;
    const isPir = (e.type || "").includes("PIR");
    L.circleMarker([e.lat, e.lon], {
      radius: 8,
      color: "#ffffff",
      weight: 2,
      fillColor: isPir ? "#f59e0b" : "#ef4444",
      fillOpacity: 0.95
    })
      .addTo(incidentLayer)
      .bindPopup(`<strong>${e.type}</strong> (${e.node || "Rover"})<br>${e.details}<br><small>${e.timestamp}</small>`);
  });

  // 6. GPS Estimated Accuracy Ring
  accuracyLayer.clearLayers();
  const acc = estimateGpsAccuracy(liveTelemetry.v8);
  const pos = roverMarker.getLatLng();
  L.circle(pos, {
    radius: acc.meters,
    color: "#38bdf8",
    weight: 1.2,
    dashArray: "4 4",
    fillColor: "#38bdf8",
    fillOpacity: 0.1
  }).addTo(accuracyLayer);

  const gBadge = document.getElementById("mapGpsBadge");
  gBadge.textContent = `GPS: ${acc.label} (${liveTelemetry.v8} Sats)`;
  gBadge.className = "pill " + acc.cls;
  document.getElementById("mapAccBadge").textContent = `Est. Acc: \u00B1${acc.meters.toFixed(1)} m`;

  return cov;
}

// =========================================================================
// C. ADVANCED ANALYTICS (4 CHART.JS GRAPHS + HISTORICAL COMPARISON)
// =========================================================================
let dailyChart = null, diamBarChart = null, diamLineChart = null, surveyCompChart = null;

function getChartPalette() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    tick: isLight ? "#365446" : "#93b0a0",
    grid: isLight ? "rgba(19, 58, 42, 0.10)" : "rgba(147, 179, 163, 0.14)",
    legend: isLight ? "#13251c" : "#d9ebe1"
  };
}

function initCharts() {
  if (typeof Chart === "undefined") return;
  const pal = getChartPalette();
  const baseScales = {
    x: { ticks: { color: pal.tick }, grid: { display: false } },
    y: { beginAtZero: true, ticks: { color: pal.tick }, grid: { color: pal.grid } }
  };

  dailyChart = new Chart(document.getElementById("dailyBarChart"), {
    type: "bar",
    data: { labels: [], datasets: [{ label: "Trees / Day", data: [], backgroundColor: "#10b981", borderRadius: 6 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales }
  });

  diamBarChart = new Chart(document.getElementById("diamBarChart"), {
    type: "bar",
    data: {
      labels: ["<10 cm", "10-15 cm", "15-20 cm", "20-25 cm", ">25 cm"],
      datasets: [{ label: "Trees", data: [0, 0, 0, 0, 0], backgroundColor: ["#059669", "#10b981", "#d6b66f", "#d97706", "#c2410c"], borderRadius: 6 }]
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales }
  });

  diamLineChart = new Chart(document.getElementById("diamLineChart"), {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label: "Diameter (cm)", data: [], borderColor: "#38d69b", backgroundColor: "rgba(56,214,155,0.18)",
        fill: true, tension: 0.35, pointRadius: 4, pointBackgroundColor: "#d6b66f"
      }]
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: baseScales }
  });

  surveyCompChart = new Chart(document.getElementById("surveyCompChart"), {
    type: "bar",
    data: {
      labels: [],
      datasets: [
        { label: "Trees Counted", data: [], backgroundColor: "#10b981", borderRadius: 5 },
        { label: "Avg Diameter (cm)", data: [], backgroundColor: "#d6b66f", borderRadius: 5 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: pal.legend, boxWidth: 12 } } },
      scales: baseScales
    }
  });
}

function refreshChartColors() {
  const pal = getChartPalette();
  [dailyChart, diamBarChart, diamLineChart, surveyCompChart].forEach(ch => {
    if (!ch) return;
    ch.options.scales.x.ticks.color = pal.tick;
    ch.options.scales.y.ticks.color = pal.tick;
    ch.options.scales.y.grid.color = pal.grid;
    if (ch.options.plugins.legend && ch.options.plugins.legend.labels) {
      ch.options.plugins.legend.labels.color = pal.legend;
    }
    ch.update();
  });
}

function getSurveySummaries() {
  return db.surveys.map(s => {
    const tList = db.trees.filter(t => t.surveyId === s.id);
    const gList = db.gpsTrack.filter(p => p.surveyId === s.id);
    const iList = db.incidents.filter(e => e.surveyId === s.id);
    const avg = tList.length ? Number((tList.reduce((sum, t) => sum + Number(t.diameterCm || 0), 0) / tList.length).toFixed(1)) : 0;
    const dist = Number(computeTrackDistance(gList).toFixed(1));
    const cov = computeCoverageGrid(gList, db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] }, boxSizeMeters);
    return { id: s.id, name: s.name, startedAt: s.startedAt, trees: tList.length, avgDiam: avg, dist, covPct: cov.pct, incidents: iList.length };
  });
}

function updateAnalyticsAndKpis(cov) {
  const trees = filterBySurvey(db.trees);
  const track = filterBySurvey(db.gpsTrack);
  const diams = trees.map(t => Number(t.diameterCm || 0)).filter(n => !isNaN(n));
  const avg = diams.length ? (diams.reduce((a, b) => a + b, 0) / diams.length) : 0;
  const minD = diams.length ? Math.min(...diams) : 0;
  const maxD = diams.length ? Math.max(...diams) : 0;
  const distM = computeTrackDistance(track);

  // Update KPI Cards & Expandable Drawers
  const sap = diams.filter(d => d < 12).length;
  const med = diams.filter(d => d >= 12 && d <= 20).length;
  const mat = diams.filter(d => d > 20).length;
  document.getElementById("kTotalExtra").textContent = `Small (<12cm): ${sap}  |  Medium (12-20cm): ${med}  |  Mature (>20cm): ${mat}`;

  const hrs = Math.max(opSeconds / 3600, 1 / 60);
  const rate = trees.length ? Math.round(trees.length / hrs) : 0;
  document.getElementById("kTodayExtra").textContent = `Active: ${getActiveSurveyObj().name}  |  Est. rate: ~${rate} trees/hr`;
  document.getElementById("kDiamExtra").textContent = diams.length
    ? `Min: ${minD.toFixed(1)} cm  |  Avg: ${avg.toFixed(1)} cm  |  Max: ${maxD.toFixed(1)} cm`
    : "Min: -- | Avg: -- | Max: --";

  const acc = estimateGpsAccuracy(liveTelemetry.v8);
  document.getElementById("kGpsQuality").textContent = `Fix: ${acc.label}`;
  document.getElementById("kSatsExtra").textContent = `Est. accuracy: \u00B1${acc.meters.toFixed(1)} m  |  Logged track pts: ${track.length}`;

  document.getElementById("kCoverage").textContent = `${cov.pct}%`;
  document.getElementById("kCovFill").style.width = `${cov.pct}%`;
  document.getElementById("kCovExtra").textContent = `${cov.visitedCount} of ${cov.totalCount} cells covered (${boxSizeMeters}x${boxSizeMeters} m box)`;

  document.getElementById("kDistance").textContent = `${distM.toFixed(1)} m`;
  document.getElementById("kOpFoot").textContent = `Op Time: ${formatOpTime(opSeconds)}`;
  const avgSpd = opSeconds > 0 ? (distM / opSeconds) : 0;
  document.getElementById("kDistExtra").textContent = `Track pts: ${track.length}  |  Avg speed: ${avgSpd.toFixed(2)} m/s`;

  // Analytics Badges
  document.getElementById("avgDiamBadge").textContent = `Avg Diameter: ${avg.toFixed(1)} cm`;
  document.getElementById("anCovBadge").textContent = `Coverage: ${cov.pct}%`;
  document.getElementById("anDistBadge").textContent = `Distance: ${distM.toFixed(1)} m`;

  // Chart 1: Trees per Day
  if (dailyChart) {
    const byDay = {};
    trees.forEach(t => {
      const day = t.date || todayISO();
      byDay[day] = (byDay[day] || 0) + 1;
    });
    const days = Object.keys(byDay).sort();
    dailyChart.data.labels = days.length ? days : [todayISO()];
    dailyChart.data.datasets[0].data = days.length ? days.map(d => byDay[d]) : [0];
    dailyChart.update();
  }

  // Chart 2: Trunk Diameter Distribution
  if (diamBarChart) {
    const buckets = [0, 0, 0, 0, 0];
    diams.forEach(d => {
      if (d < 10) buckets[0]++;
      else if (d < 15) buckets[1]++;
      else if (d < 20) buckets[2]++;
      else if (d < 25) buckets[3]++;
      else buckets[4]++;
    });
    diamBarChart.data.datasets[0].data = buckets;
    diamBarChart.update();
  }

  // Chart 3: Recent Trend
  if (diamLineChart) {
    const recent = trees.slice(0, 12).reverse();
    diamLineChart.data.labels = recent.map(t => `#${t.treeNo}`);
    diamLineChart.data.datasets[0].data = recent.map(t => Number(t.diameterCm || 0));
    diamLineChart.update();
  }

  // Chart 4 + Table: Historical Survey Comparison
  const summaries = getSurveySummaries();
  if (surveyCompChart) {
    surveyCompChart.data.labels = summaries.map(s => s.name);
    surveyCompChart.data.datasets[0].data = summaries.map(s => s.trees);
    surveyCompChart.data.datasets[1].data = summaries.map(s => s.avgDiam);
    surveyCompChart.update();
  }

  document.getElementById("surveyCompBody").innerHTML = summaries.map(s => `
    <tr>
      <td><strong>${s.name}</strong>${s.id === db.activeSurveyId ? " (Active)" : ""}</td>
      <td class="mono">${s.startedAt}</td>
      <td>${s.trees}</td>
      <td>${s.avgDiam.toFixed(1)} cm</td>
      <td>${s.dist.toFixed(1)} m</td>
      <td>${s.covPct}%</td>
      <td>${s.incidents}</td>
    </tr>`).join("");
}

// =========================================================================
// D. THREE-NODE LIVE MONITORING & DIRECT UART STAR DIAGNOSTICS
// =========================================================================
function inferIncidentNode(type, details) {
  const txt = `${type || ""} ${details || ""}`.toUpperCase();
  if (txt.includes("FIRE") || txt.includes("IMU") || txt.includes("TILT") || txt.includes("COMP") || txt.includes("FENCE") || txt.includes("GPS")) return "Node B";
  if (txt.includes("OBS") || txt.includes("CLF") || txt.includes("US-1") || txt.includes("ESTP") || txt.includes("TMO") || txt.includes("MOTOR")) return "Node C";
  return "Node A";
}


// =========================================================================
// V9.0 HARDWARE TELEMETRY PARSERS (V36, V37, V38, V39)
// =========================================================================
function parseV36(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  // Format from Node A V9.0: "A:ON B:ON C:ON | CRC:0/0"
  const mA = s.match(/A:(ON|OFF)/i);
  const mB = s.match(/B:(ON|OFF)/i);
  const mC = s.match(/C:(ON|OFF)/i);
  const mCrc = s.match(/CRC:(\d+)\/(\d+)/i);
  if (!mA && !mB && !mC) return false;

  const now = new Date();
  hwNodeState.hasV36 = true;
  if (mA) { hwNodeState.aOn = mA[1].toUpperCase() === "ON"; if (hwNodeState.aOn) hwNodeState.lastSeenA = now; }
  if (mB) { hwNodeState.bOn = mB[1].toUpperCase() === "ON"; if (hwNodeState.bOn) hwNodeState.lastSeenB = now; }
  if (mC) { hwNodeState.cOn = mC[1].toUpperCase() === "ON"; if (hwNodeState.cOn) hwNodeState.lastSeenC = now; }
  if (mCrc) { hwNodeState.crcB = Number(mCrc[1]); hwNodeState.crcC = Number(mCrc[2]); }
  return true;
}

function parseV37(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  // Format from Node A V9.0: "Avg:14.2cm Conf:HIGH Rej:1 Dup:0"
  const mAvg  = s.match(/Avg:([\d.]+)cm/i);
  const mConf = s.match(/Conf:(HIGH|MED|LOW|--)/i);
  const mRej  = s.match(/Rej:(\d+)/i);
  const mDup  = s.match(/Dup:(\d+)/i);
  if (!mAvg && !mConf && !mRej && !mDup) return false;

  hwNodeState.hasV37 = true;
  if (mAvg)  hwNodeState.hwAvgDiam = Number(mAvg[1]);
  if (mConf) hwNodeState.hwConf = mConf[1].toUpperCase();
  if (mRej)  hwNodeState.hwRej = Number(mRej[1]);
  if (mDup)  hwNodeState.hwDup = Number(mDup[1]);
  return true;
}

function parseV38AndMerge(raw, lat, lon) {
  const s = String(raw || "").trim();
  const badge = document.getElementById("v38RawBadge");
  if (badge) {
    badge.textContent = s ? `V38 HW FAULTS: ${s}` : "V38 HW FAULTS: NO FAULTS";
    badge.className = "pill " + (!s || s.toUpperCase() === "NO FAULTS" ? "neutral" : "alert");
  }
  if (!s || s.toUpperCase() === "NO FAULTS") return false;

  // Format from Node A V9.0: "124s C:OBS | 88s B:GPS_LOSS | 12s A:POWERON"
  let added = false;
  s.split("|").map(part => part.trim()).filter(Boolean).forEach(entry => {
    const m = entry.match(/^(\d+)s\s+([ABC]):(.+)$/i);
    if (!m) return;
    const upSec = m[1];
    const nodeChar = m[2].toUpperCase();
    const code = m[3].trim();
    const key = `${upSec}_${nodeChar}_${code}`;
    if (seenHwFaultKeys.has(key)) return;
    seenHwFaultKeys.add(key);

    const nodeLabel = `Node ${nodeChar}`;
    const alreadyInDb = db.incidents.some(e => e.hwKey === key);
    if (!alreadyInDb) {
      db.incidents.unshift({
        hwKey: key,
        surveyId: db.activeSurveyId,
        node: nodeLabel,
        timestamp: new Date().toLocaleString(),
        type: code.includes("FIRE") ? "WILDFIRE ALERT" : `HW FAULT (${code})`,
        details: `Reported by ${nodeLabel} at ${upSec}s uptime (V38 Ring Buffer)`,
        lat: lat !== null && lat !== undefined ? lat : "",
        lon: lon !== null && lon !== undefined ? lon : ""
      });
      added = true;
    }
  });
  return added;
}

function parseV39(raw) {
  const s = String(raw || "").trim();
  if (!s) return false;
  // Format from Node A V9.0: "AUTO | G:12 I:OK M:OK U:OK"
  const mMode = s.match(/^([A-Z0-9\-]+)\s*\|/i);
  const mG = s.match(/G:([^\s]+)/i);
  const mI = s.match(/I:([^\s]+)/i);
  const mM = s.match(/M:([^\s]+)/i);
  const mU = s.match(/U:([^\s]+)/i);
  if (!mMode && !mG && !mI) return false;

  hwNodeState.hasV39 = true;
  if (mMode) hwNodeState.hwMode = mMode[1].toUpperCase();
  if (mG)    hwNodeState.hwGps  = mG[1].toUpperCase();
  if (mI)    hwNodeState.hwImu  = mI[1].toUpperCase();
  if (mM)    hwNodeState.hwMag  = mM[1].toUpperCase();
  if (mU)    hwNodeState.hwUs   = mU[1].toUpperCase();
  return true;
}

function setConfidenceBadge(el, conf) {
  if (!el) return;
  const c = String(conf || "--").toUpperCase();
  el.textContent = `CONF: ${c}`;
  el.className = "conf-badge" + (c === "HIGH" ? " high" : (c === "MED" ? " med" : (c === "LOW" ? " low" : "")));
}

const NODE_SPEC = {
  A: {
    title: "Node A (V9.0) — Dual-Core Hub, Supervision, Tree Confidence & Blynk (V0–V39)",
    uart: "500ms HB_A/B/C Heartbeats • UART1 (25/26 ↔ B) & UART2 (32/33 ↔ C) • 115200 baud • CRC-16 + BOOT_B/C Recovery",
    summary: "Core 0 isolates Wi-Fi & change-only Blynk sync (V0–V39). Core 1 supervises 500ms heartbeats, maintains a 10-entry fault ring buffer, runs strict IR1→IR2 sequencing + 7-angle cluster-median trunk estimation with HIGH/MED/LOW confidence, and supports Safe Shutdown (X).",
    pins: [
      ["GPIO 25 / 26", "UART1 TX/RX ↔ Node B (115200 baud)"],
      ["GPIO 32 / 33", "UART2 TX/RX ↔ Node C (115200 baud)"],
      ["GPIO 16 / 17", "Dual-IR Tree Sensors (IR1 → IR2 directional)"],
      ["GPIO 4", "SG90/MG90S Servo (45°–135°, 7-angle scan)"],
      ["GPIO 18 / 27", "Trunk HC-SR04 TRIG / ECHO (1k/2k divider)"],
      ["GPIO 19 & 23", "PIR Wildlife Motion & Offline AUTO/RESET Button"],
      ["GPIO 21 / 22", "16x4 I2C LCD (0x27) with bus recovery"]
    ]
  },
  B: {
    title: "Node B (V8.0) — GPS Quality, Compass Cal Check, 50 Hz 9-DOF & Nav FSM",
    uart: "UART1 (GPIO 25 TX / 26 RX ↔ Node A) • 115200 baud • CRC-16 Verified (MOVE / FIRE / GPS_POS / NAV_STAT)",
    summary: "Enforces HDOP <= 3.5 & 15 m/s GPS spike rejection, validates compass |B| baseline at boot, runs 50 Hz native MPU6050 tilt filtering + 9-DOF fusion, explicit Navigation FSM with 3s GPS-loss heading hold, and sends 500ms HB_B health packets.",
    pins: [
      ["GPIO 25 / 26", "UART1 TX/RX ↔ Node A (Direct UART Star)"],
      ["GPIO 16 / 17", "NEO-6M GPS Serial2 (9600 baud, HDOP <= 3.5)"],
      ["GPIO 21 / 22", "I2C Bus: MPU6050 (0x68/0x69) + QMC5883L (0x0D)"],
      ["GPIO 32 / 33 / 34", "3x Digital DO Flame Sensors (3.3V, 400ms latch)"],
      ["NVS Flash", "Stores Home Origin, Marked WPs & Surveyed Route"]
    ]
  },
  C: {
    title: "Node C (V7.0) — Asymmetric Slew, Smooth Steer, 3-Stage Escape & Supervision",
    uart: "UART1 (GPIO 21 TX / 39 VN RX + 10kΩ pull-up ↔ Node A) • 115200 baud • 2-Stage No-TMO (1.0s soft / 3.5s latch)",
    summary: "Core 0 runs Median-3 ultrasonic filtering. Core 1 adds asymmetric accel/decel slew (10/18), smooth steering transitions (12), rear-aware 3-stage obstacle escape, 2-stage command supervision (1.0s soft / 3.5s latch), and 500ms HB_C heartbeats.",
    pins: [
      ["GPIO 21 / 39 (VN)", "UART1 TX/RX ↔ Node A (10kΩ pull-up on GPIO 39)"],
      ["GPIO 22, 25, 26", "Left 60 RPM Motor Pair (EN_L, IN1_L, IN2_L)"],
      ["GPIO 23, 27, 14", "Right 60 RPM Motor Pair (EN_R, IN1_R, IN2_R)"],
      ["GPIO 4/34, 16/35", "Front-Left & Front-Right HC-SR04 (1k/2k divider)"],
      ["GPIO 17 / 36", "Rear HC-SR04 Reverse & Recovery Protection"],
      ["GPIO 32,33,18,19", "4x Corner Cliff IR Sensors (V31 Lab Bypass)"],
      ["GPIO 13", "NC Emergency Stop Loop (LOW = Safe, OPEN = Stop)"]
    ]
  }
};

function updateThreeNodeMonitor() {
  const diag = String(liveTelemetry.v9 || "").toUpperCase();
  const active = isRoverOnline || isSimulating;
  const fallbackSeen = lastSyncAt ? lastSyncAt.toLocaleTimeString() : "--";

  // Direct V36 live 3-node status (falls back cleanly when connected to older V8.3.3 firmware)
  const aOnline = hwNodeState.hasV36 ? (active && hwNodeState.aOn) : active;
  const bOnline = hwNodeState.hasV36 ? (active && hwNodeState.bOn) : active;
  const cOnline = hwNodeState.hasV36 ? (active && hwNodeState.cOn) : active;

  const seenA = hwNodeState.lastSeenA ? hwNodeState.lastSeenA.toLocaleTimeString() : fallbackSeen;
  const seenB = hwNodeState.lastSeenB ? hwNodeState.lastSeenB.toLocaleTimeString() : fallbackSeen;
  const seenC = hwNodeState.lastSeenC ? hwNodeState.lastSeenC.toLocaleTimeString() : fallbackSeen;

  // Update UART Star header badge with live V36 CRC counts
  const uBadge = document.getElementById("uartBusBadge");
  if (uBadge) {
    if (hwNodeState.hasV36 && active) {
      uBadge.textContent = `V36 UART: A:${aOnline ? "ON" : "OFF"} B:${bOnline ? "ON" : "OFF"} C:${cOnline ? "ON" : "OFF"} | CRC:${hwNodeState.crcB}/${hwNodeState.crcC}`;
      const anyDrop = !bOnline || !cOnline || hwNodeState.crcB > 0 || hwNodeState.crcC > 0;
      uBadge.className = "pill " + (anyDrop ? "alert" : "online");
    } else {
      uBadge.textContent = "UART STAR: 115200 BAUD • CRC-16";
      uBadge.className = "pill gold";
    }
  }

  // Update top Sensor Health strip from V39
  const sStrip = document.getElementById("sysSensorHealth");
  if (sStrip) {
    if (hwNodeState.hasV39 && active) {
      sStrip.textContent = `G:${hwNodeState.hwGps} I:${hwNodeState.hwImu} M:${hwNodeState.hwMag} U:${hwNodeState.hwUs}`;
    } else if (active) {
      sStrip.textContent = `G:${liveTelemetry.v8} I:${diag.includes("IMU") ? "NO" : "OK"} M:${diag.includes("[GYRO]") ? "EMI" : "OK"} U:${bypassState.V32 ? "BYP" : "OK"}`;
    } else {
      sStrip.textContent = "G:-- I:-- M:-- U:--";
    }
  }

  // Update Tree Confidence & Filter stats from V37
  const confVal = hwNodeState.hasV37 ? hwNodeState.hwConf : (db.trees[0] && db.trees[0].confidence ? db.trees[0].confidence : "--");
  setConfidenceBadge(document.getElementById("kTreeConfBadge"), confVal);
  const fFoot = document.getElementById("kTreeFilterFoot");
  if (fFoot) fFoot.textContent = `7-Angle Cluster Median (Rej: ${hwNodeState.hwRej} | Dup: ${hwNodeState.hwDup})`;
  const anConf = document.getElementById("anConfBadge");
  if (anConf) anConf.textContent = `V37: Conf ${confVal} | Rej: ${hwNodeState.hwRej} | Dup: ${hwNodeState.hwDup}`;

  const faultsA = db.incidents.filter(e => (e.node || inferIncidentNode(e.type, e.details)) === "Node A");
  const faultsB = db.incidents.filter(e => (e.node || inferIncidentNode(e.type, e.details)) === "Node B");
  const faultsC = db.incidents.filter(e => (e.node || inferIncidentNode(e.type, e.details)) === "Node C");

  // Node A Status
  const stA = document.getElementById("nAState");
  stA.textContent = isSimulating ? "SIMULATING" : (aOnline ? "ONLINE" : "OFFLINE");
  stA.className = "pill mini-pill " + (aOnline ? "online" : "offline");
  document.getElementById("nALink").textContent = isSimulating ? "Local Demo Loop" : (lastApiLatencyMs ? `Blynk Core 0 (${lastApiLatencyMs} ms)` : "Blynk Core 0");
  document.getElementById("nASeen").textContent = seenA;
  document.getElementById("nASensors").innerHTML = [
    `<span class="sp-pill ${aOnline ? "" : "dim"}">Wi-Fi / Core 0</span>`,
    `<span class="sp-pill ${aOnline ? "" : "dim"}">Dual-IR (${liveTelemetry.v0})</span>`,
    `<span class="sp-pill ${aOnline ? "" : "dim"}">Conf: ${confVal}</span>`,
    `<span class="sp-pill ${liveTelemetry.v4 === 1 ? "warn" : (aOnline ? "" : "dim")}">PIR: ${liveTelemetry.v4 === 1 ? "MOTION" : "OK"}</span>`,
    `<span class="sp-pill ${aOnline ? "" : "dim"}">16x4 LCD</span>`
  ].join("");

  // Node B Status (Uses live V36 + V39 when available)
  const imuBad = hwNodeState.hasV39 ? (hwNodeState.hwImu === "NO") : diag.includes("IMU");
  const magEmi = hwNodeState.hasV39 ? (hwNodeState.hwMag === "EMI") : diag.includes("[GYRO]");
  const magBad = hwNodeState.hasV39 ? (hwNodeState.hwMag === "NO") : diag.includes("COMPASS");
  const gpsOkB = hwNodeState.hasV39 ? (hwNodeState.hwGps !== "NO" && hwNodeState.hwGps !== "--") : (liveTelemetry.v8 >= 4);
  const bFault = diag.includes("FIRE") || imuBad || magBad || diag.includes("TILT") || diag.includes("MAG CAL");
  const bWarn  = magEmi || diag.includes("GPS LOSS") || diag.includes("WAIT GPS") || (bOnline && !gpsOkB);

  const stB = document.getElementById("nBState");
  stB.textContent = !bOnline ? "OFFLINE" : (bFault ? "FAULT" : (bWarn ? "DEGRADED" : "HEALTHY"));
  stB.className = "pill mini-pill " + (!bOnline ? "offline" : (bFault ? "offline" : (bWarn ? "alert" : "online")));
  document.getElementById("nBLink").textContent = bOnline
    ? `UART1 OK${hwNodeState.hasV36 ? ` (CRC:${hwNodeState.crcB})` : ""}`
    : (active ? "UART1 LOST!" : "UART1 Idle");
  document.getElementById("nBSeen").textContent = seenB;
  document.getElementById("nBSensors").innerHTML = [
    `<span class="sp-pill ${!bOnline ? "dim" : (gpsOkB ? "" : "warn")}">GPS: ${hwNodeState.hasV39 ? hwNodeState.hwGps : liveTelemetry.v8}</span>`,
    `<span class="sp-pill ${!bOnline ? "dim" : (imuBad ? "bad" : "")}">MPU6050: ${hwNodeState.hasV39 ? hwNodeState.hwImu : (imuBad ? "NO" : "OK")}</span>`,
    `<span class="sp-pill ${!bOnline ? "dim" : (magBad ? "bad" : (magEmi ? "warn" : ""))}">QMC5883L: ${hwNodeState.hasV39 ? hwNodeState.hwMag : (magEmi ? "EMI" : "OK")}</span>`,
    `<span class="sp-pill ${!bOnline ? "dim" : (diag.includes("FIRE") ? "bad" : (bypassState.V33 ? "warn" : ""))}">Flame: ${diag.includes("FIRE") ? "ALERT" : (bypassState.V33 ? "BYP" : "SAFE")}</span>`
  ].join("");

  // Node C Status (Uses live V36 + V39 when available)
  const usErr  = hwNodeState.hasV39 ? (hwNodeState.hwUs === "ERR") : (diag.includes("US-1") || diag.includes("OBS"));
  const usByp  = hwNodeState.hasV39 ? (hwNodeState.hwUs === "BYP") : Boolean(bypassState.V32);
  const cFault = diag.includes("TMO") || diag.includes("ESTP") || diag.includes("CLF") || diag.includes("US-1") || diag.includes("OBS") || usErr;
  const cBypass = bypassState.V30 || bypassState.V31 || bypassState.V32 || bypassState.V34;

  const stC = document.getElementById("nCState");
  stC.textContent = !cOnline ? "OFFLINE" : (cFault ? "LATCHED" : (cBypass ? "LAB BYPASS" : "HEALTHY"));
  stC.className = "pill mini-pill " + (!cOnline ? "offline" : (cFault ? "offline" : (cBypass ? "gold" : "online")));
  document.getElementById("nCLink").textContent = !cOnline
    ? (active ? "UART2 LOST!" : "UART2 Idle")
    : (diag.includes("TMO") ? "UART2 TMO!" : `UART2 OK${hwNodeState.hasV36 ? ` (CRC:${hwNodeState.crcC})` : ""}`);
  document.getElementById("nCSeen").textContent = seenC;
  document.getElementById("nCSensors").innerHTML = [
    `<span class="sp-pill ${!cOnline ? "dim" : (currentAutoState ? "" : "dim")}">60 RPM Slew</span>`,
    `<span class="sp-pill ${!cOnline ? "dim" : (usErr ? "bad" : (usByp ? "warn" : ""))}">3x US: ${hwNodeState.hasV39 ? hwNodeState.hwUs : (usByp ? "BYP" : "OK")}</span>`,
    `<span class="sp-pill ${!cOnline ? "dim" : (diag.includes("CLF") ? "bad" : (bypassState.V31 ? "warn" : ""))}">Cliff IR: ${bypassState.V31 ? "BYP" : "ON"}</span>`,
    `<span class="sp-pill ${!cOnline ? "dim" : (diag.includes("ESTP") ? "bad" : (bypassState.V34 ? "warn" : ""))}">NC E-Stop</span>`
  ].join("");

  const setFC = (id, cnt) => {
    const el = document.getElementById(id);
    el.textContent = `${cnt} Event${cnt === 1 ? "" : "s"}`;
    el.classList.toggle("has-fault", cnt > 0);
  };
  setFC("nAFaultCnt", faultsA.length);
  setFC("nBFaultCnt", faultsB.length);
  setFC("nCFaultCnt", faultsC.length);

  renderNodeDetail(selectedNodeKey);
}

function renderNodeDetail(key) {
  selectedNodeKey = key;
  const info = NODE_SPEC[key];
  document.getElementById("nodeDetailBox").innerHTML = `
    <strong style="color:var(--gold-soft);font-size:0.95rem;">${info.title}</strong>
    <p style="font-size:0.78rem;color:var(--emerald);margin-top:4px;" class="mono">${info.uart}</p>
    <p style="font-size:0.82rem;color:var(--text-soft);margin-top:6px;">${info.summary}</p>
    <div class="pin-grid">
      ${info.pins.map(([p, d]) => `<div class="pin-item"><code>${p}</code><br/>${d}</div>`).join("")}
    </div>
  `;

  const nodeLabel = `Node ${key}`;
  document.getElementById("nodeFaultTitle").textContent = `${nodeLabel} — Fault & Event History`;
  const list = db.incidents.filter(e => (e.node || inferIncidentNode(e.type, e.details)) === nodeLabel);
  document.getElementById("nodeFaultList").innerHTML = list.length
    ? list.slice(0, 15).map(e => `
        <div class="fault-row ${(e.type || "").includes("PIR") ? "pir" : ""}">
          <strong>${e.type}</strong> &mdash; ${e.details}
          <small>${e.timestamp}${e.lat ? ` • ${e.lat}, ${e.lon}` : ""}</small>
        </div>`).join("")
    : `<p class="muted" style="padding:8px 0;">No faults or events logged for ${nodeLabel}.</p>`;
}

document.querySelectorAll(".node-live-card").forEach(card => {
  const select = () => {
    document.querySelectorAll(".node-live-card").forEach(c => c.classList.remove("active"));
    card.classList.add("active");
    renderNodeDetail(card.dataset.node);
  };
  card.addEventListener("click", select);
  card.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(); } });
});

// =========================================================================
// BLYNK CLOUD REST API POLLING & COMMANDS
// =========================================================================
function getBlynkConfig() {
  const server = (document.getElementById("blynkServer").value || "blr1.blynk.cloud").trim();
  const token = (document.getElementById("blynkToken").value || "").trim();
  return { server, token, base: `https://${server}/external/api` };
}

function updateBypassChips() {
  const labels = { V30: "V30 Force Manual", V31: "V31 Cliff Bypass", V32: "V32 US Bypass", V33: "V33 Flame Bypass", V34: "V34 E-Stop Bypass" };
  Object.keys(labels).forEach(pin => {
    const el = document.getElementById("byp" + pin);
    if (!el) return;
    const on = bypassState[pin] === 1;
    el.textContent = `${labels[pin]}: ${on ? "ON" : "OFF"}`;
    el.classList.toggle("warn-on", on);
  });
}

async function pollBlynk() {
  const { token, base } = getBlynkConfig();
  if (!token) return;
  const t0 = performance.now();

  try {
    const [onlineRes, pinsRes] = await Promise.all([
      fetch(`${base}/isHardwareConnected?token=${encodeURIComponent(token)}`),
      fetch(`${base}/get?token=${encodeURIComponent(token)}&V0&V1&V2&V4&V5&V7&V8&V9&V10&V14&V30&V31&V32&V33&V34&V35&V36&V37&V38&V39`)
    ]);
    if (!pinsRes.ok) throw new Error("HTTP " + pinsRes.status);

    lastApiLatencyMs = Math.round(performance.now() - t0);
    lastSyncAt = new Date();
    isRoverOnline = (await onlineRes.text()).trim() === "true";
    const d = await pinsRes.json();

    const badge = document.getElementById("connBadge");
    badge.innerHTML = `<span class="dot"></span>${isRoverOnline ? "ROVER ONLINE" : "ROVER OFFLINE"}`;
    badge.className = "pill " + (isRoverOnline ? "online" : "offline");
    document.getElementById("sysLatency").textContent = `${lastApiLatencyMs} ms`;

    const v0 = Number(d.V0 || 0);
    const v1 = Number(d.V1 || 0);
    const v2 = Number(d.V2 || 0);
    const v4 = Number(d.V4 || 0);
    const v5 = String(d.V5 || "BOX 3x3m");
    const v7 = String(d.V7 || "");
    const v8 = Number(d.V8 || 0);
    const v9 = String(d.V9 || "READY");
    const v10 = Number(d.V10 || 0);
    const v35 = String(d.V35 || "NORMAL SAFETY");
    const v36 = String(d.V36 || "");
    const v37 = String(d.V37 || "");
    const v38 = String(d.V38 || "");
    const v39 = String(d.V39 || "");
    currentAutoState = Number(d.V14 || 0);

    liveTelemetry = { v0, v1, v2, v4, v5, v7, v8, v9, v10, v35, v36, v37, v38, v39 };
    parseV36(v36);
    parseV37(v37);
    parseV39(v39);
    ["V30", "V31", "V32", "V33", "V34"].forEach(p => { if (d[p] !== undefined) bypassState[p] = Number(d[p]) ? 1 : 0; });
    updateBypassChips();

    document.getElementById("kTotal").textContent = v0;
    document.getElementById("kToday").textContent = v1;
    document.getElementById("kDiam").textContent = `${v2.toFixed(1)} cm`;
    document.getElementById("kSats").textContent = v8;
    document.getElementById("kDiag").textContent = v9;
    document.getElementById("kRoute").textContent = `Route: ${v5}`;
    document.getElementById("kDiagExtra").textContent = `Safety: ${v35} | Core 0 Blynk Isolated • Zero-TMO`;
    document.getElementById("gpsCoordText").textContent = v7 || "Waiting for GPS fix...";
    document.getElementById("sysMode").textContent = hwNodeState.hasV39 ? hwNodeState.hwMode : (v9.includes("FAULT") || v9.includes("FIRE") ? "FAULT" : (currentAutoState ? "AUTO" : (bypassState.V30 ? "MANUAL" : "READY")));
    setCompass(v10);

    const fBadge = document.getElementById("fusionBadge");
    if (v9.includes("[GYRO]")) fBadge.textContent = "GYRO EMI GUARD";
    else if (v9.includes("[9DOF]")) fBadge.textContent = "9-DOF ACTIVE";
    else if (v9.includes("[MAG]")) fBadge.textContent = "COMPASS ONLY";

    const autoBtn = document.getElementById("btnToggleAuto");
    autoBtn.textContent = currentAutoState ? "AUTO PATROL (V14): ON" : "AUTO PATROL (V14): OFF";
    autoBtn.classList.toggle("on", currentAutoState === 1);

    const pirBadge = document.getElementById("pirBadge");
    pirBadge.textContent = v4 === 1 ? "PIR: MOTION!" : "PIR: CLEAR";
    pirBadge.className = "pill " + (v4 === 1 ? "alert" : "neutral");

    // Parse GPS coordinates
    let lat = null, lon = null;
    const parts = v7.split(",");
    if (parts.length === 2) {
      const pLat = parseFloat(parts[0]), pLon = parseFloat(parts[1]);
      if (!isNaN(pLat) && !isNaN(pLon) && (Math.abs(pLat) > 0.001 || Math.abs(pLon) > 0.001)) {
        lat = pLat; lon = pLon;
        roverMarker.setLatLng([lat, lon]);
        map.panTo([lat, lon]);
        const prev = db.gpsTrack[db.gpsTrack.length - 1];
        if (!prev || Math.abs(prev.lat - lat) > 0.00001 || Math.abs(prev.lon - lon) > 0.00001) {
          db.gpsTrack.push({ surveyId: db.activeSurveyId, timestamp: new Date().toLocaleString(), lat, lon, sats: v8, headingDeg: Number(v10.toFixed(1)), status: v9 });
          saveDB();
        }
      }
    }

    // Merge V38 centralized hardware fault ring buffer into per-node fault log
    if (parseV38AndMerge(v38, lat, lon)) {
      saveDB();
    }

    // Auto-log newly verified tree with V37 confidence status
    if (lastTreeCount >= 0 && v0 > lastTreeCount) {
      db.trees.unshift({
        surveyId: db.activeSurveyId, date: todayISO(), timestamp: new Date().toLocaleString(),
        treeNo: v0, diameterCm: Number(v2.toFixed(2)),
        confidence: hwNodeState.hasV37 ? hwNodeState.hwConf : "HIGH",
        lat: lat !== null ? lat : DEFAULT_CENTER[0], lon: lon !== null ? lon : DEFAULT_CENTER[1], status: v9
      });
      saveDB();
    }
    lastTreeCount = v0;

    // Auto-log Fire / Fault
    if ((v9.includes("FIRE") || v9.includes("FAULT")) && v9 !== lastDiagText) {
      const type = v9.includes("FIRE") ? "WILDFIRE ALERT" : "SAFETY FAULT";
      db.incidents.unshift({
        surveyId: db.activeSurveyId, node: inferIncidentNode(type, v9),
        timestamp: new Date().toLocaleString(), type, details: v9,
        lat: lat !== null ? lat : "", lon: lon !== null ? lon : ""
      });
      saveDB();
    }
    lastDiagText = v9;

    // Auto-log PIR motion rising edge
    if (v4 === 1 && lastPirState === 0) {
      db.incidents.unshift({
        surveyId: db.activeSurveyId, node: "Node A",
        timestamp: new Date().toLocaleString(), type: "WILDLIFE MOTION (PIR)",
        details: "PIR sensor triggered on Node A (GPIO 19)",
        lat: lat !== null ? lat : "", lon: lon !== null ? lon : ""
      });
      saveDB();
    }
    lastPirState = v4;
    updateThreeNodeMonitor();
  } catch (err) {
    console.error("Blynk poll error:", err);
    isRoverOnline = false;
    const badge = document.getElementById("connBadge");
    badge.innerHTML = `<span class="dot"></span>API ERROR`;
    badge.className = "pill offline";
    updateThreeNodeMonitor();
  }
}

async function writeBlynkPin(pin, val) {
  const { token, base } = getBlynkConfig();
  if (!token) {
    alert("Please paste your BLYNK_AUTH_TOKEN first.");
    return false;
  }
  try {
    const res = await fetch(`${base}/update?token=${encodeURIComponent(token)}&${pin}=${encodeURIComponent(val)}`);
    return res.ok;
  } catch (err) {
    alert("Command failed: " + err.message);
    return false;
  }
}

// =========================================================================
// INDOOR EXHIBITION LIVE PATROL SIMULATOR
// =========================================================================
let simStep = 0;
function toggleSimulation() {
  const btn = document.getElementById("btnSimulate");
  const mdBtn = document.getElementById("mdSim");
  if (isSimulating) {
    clearInterval(simTimer);
    simTimer = null;
    isSimulating = false;
    btn.textContent = "Simulate Live Patrol";
    btn.classList.remove("sim-on");
    if (mdBtn) mdBtn.textContent = "Simulate";
    document.getElementById("sysMode").textContent = "STANDBY";
    document.getElementById("connBadge").innerHTML = `<span class="dot"></span>OFFLINE`;
    document.getElementById("connBadge").className = "pill offline";
    updateThreeNodeMonitor();
    return;
  }

  isSimulating = true;
  simStep = 0;
  btn.textContent = "Stop Simulation";
  btn.classList.add("sim-on");
  if (mdBtn) mdBtn.textContent = "Stop Sim";

  const home = db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] };
  const latM = 1 / 111111;
  const lonM = 1 / (111111 * Math.cos((home.lat * Math.PI) / 180));
  const half = boxSizeMeters * 0.38;

  // Serpentine path across the patrol box
  const pathOffsets = [
    [-half, -half, 0], [0, -half, 0], [half, -half, 90],
    [half, -half * 0.35, 180], [0, -half * 0.35, 180], [-half, -half * 0.35, 90],
    [-half, half * 0.35, 0], [0, half * 0.35, 0], [half, half * 0.35, 90],
    [half, half, 180], [0, half, 180], [-half, half, 270]
  ];

  // Add 4 corner waypoints for display
  db.waypoints = [
    { lat: home.lat + half * latM, lon: home.lon - half * lonM },
    { lat: home.lat + half * latM, lon: home.lon + half * lonM },
    { lat: home.lat - half * latM, lon: home.lon + half * lonM },
    { lat: home.lat - half * latM, lon: home.lon - half * lonM }
  ];

  const runTick = () => {
    const [dy, dx, hdg] = pathOffsets[simStep % pathOffsets.length];
    const lat = Number((home.lat + dy * latM).toFixed(6));
    const lon = Number((home.lon + dx * lonM).toFixed(6));
    const sats = 14 + (simStep % 3);
    const ts = new Date().toLocaleString();
    lastSyncAt = new Date();
    lastApiLatencyMs = 28 + (simStep % 15);

    const status = (simStep % 4 === 3) ? "TURN 90 [9DOF]" : `GPS WP ${(simStep % 4) + 1}/4 [9DOF]`;
    const simConf = (simStep % 4 === 0) ? "HIGH" : "MED";
    const simV36 = "A:ON B:ON C:ON | CRC:0/0";
    const simV37 = `Avg:${(liveTelemetry.v2 || 15.4).toFixed(1)}cm Conf:${simConf} Rej:1 Dup:0`;
    const simV38 = simStep >= 8 ? "42s C:OBS | 24s A:PIR" : (simStep >= 5 ? "24s A:PIR" : "NO FAULTS");
    const simV39 = `AUTO | G:${sats} I:OK M:${simStep === 6 ? "EMI" : "OK"} U:OK`;
    liveTelemetry = {
      v0: db.trees.length, v1: filterBySurvey(db.trees).length, v2: liveTelemetry.v2,
      v4: simStep === 5 ? 1 : 0, v5: `SERPENTINE ${boxSizeMeters}x${boxSizeMeters}m (4 WPs)`,
      v7: `${lat}, ${lon}`, v8: sats, v9: status, v10: hdg, v35: "SIMULATION DEMO",
      v36: simV36, v37: simV37, v38: simV38, v39: simV39
    };
    parseV36(simV36);
    parseV37(simV37);
    parseV39(simV39);
    const v38b = document.getElementById("v38RawBadge");
    if (v38b) {
      v38b.textContent = `V38 HW FAULTS: ${simV38}`;
      v38b.className = "pill " + (simV38 === "NO FAULTS" ? "neutral" : "alert");
    }

    document.getElementById("connBadge").innerHTML = `<span class="dot"></span>SIMULATING`;
    document.getElementById("connBadge").className = "pill online";
    document.getElementById("sysMode").textContent = "AUTO (SIM)";
    document.getElementById("sysLatency").textContent = `${lastApiLatencyMs} ms`;
    document.getElementById("kSats").textContent = sats;
    document.getElementById("kDiag").textContent = status;
    document.getElementById("kRoute").textContent = `Route: ${liveTelemetry.v5}`;
    document.getElementById("gpsCoordText").textContent = `${lat}, ${lon}`;
    setCompass(hdg);

    roverMarker.setLatLng([lat, lon]);
    map.panTo([lat, lon]);
    db.gpsTrack.push({ surveyId: db.activeSurveyId, timestamp: ts, lat, lon, sats, headingDeg: hdg, status });

    // Log a simulated tree every 2 ticks
    if (simStep % 2 === 0) {
      const diam = Number((10.5 + Math.random() * 16.5).toFixed(1));
      const treeNo = db.trees.length + 1;
      db.trees.unshift({ surveyId: db.activeSurveyId, date: todayISO(), timestamp: ts, treeNo, diameterCm: diam, confidence: simConf, lat, lon, status });
      liveTelemetry.v0 = db.trees.length;
      liveTelemetry.v1 = filterBySurvey(db.trees).length;
      liveTelemetry.v2 = diam;
      document.getElementById("kTotal").textContent = liveTelemetry.v0;
      document.getElementById("kToday").textContent = liveTelemetry.v1;
      document.getElementById("kDiam").textContent = `${diam} cm`;
    }

    // Trigger 1 sample PIR event and 1 sample Obstacle Avoidance event
    if (simStep === 5) {
      db.incidents.unshift({ surveyId: db.activeSurveyId, node: "Node A", timestamp: ts, type: "WILDLIFE MOTION (PIR)", details: "PIR detected wildlife movement near patrol corridor", lat, lon });
      document.getElementById("pirBadge").textContent = "PIR: MOTION!";
      document.getElementById("pirBadge").className = "pill alert";
    } else {
      document.getElementById("pirBadge").textContent = "PIR: CLEAR";
      document.getElementById("pirBadge").className = "pill neutral";
    }
    if (simStep === 8) {
      db.incidents.unshift({ surveyId: db.activeSurveyId, node: "Node C", timestamp: ts, type: "OBSTACLE AVOIDED", details: "3-Stage Escape cleared obstacle (<25 cm) via Backoff-Turn-Fwd", lat, lon });
    }

    saveDB();
    simStep++;
    if (simStep >= pathOffsets.length) toggleSimulation();
  };

  runTick();
  simTimer = setInterval(runTick, 1300);
}

// =========================================================================
// EXPORTS: MULTI-SHEET EXCEL (.xlsx), REAL WORD (.docx), CSV & JSON BACKUP
// =========================================================================
function exportToExcel() {
  if (typeof XLSX === "undefined") {
    alert("Excel library failed to load. Check internet connection.");
    return;
  }
  const wb = XLSX.utils.book_new();
  const trees = filterBySurvey(db.trees);
  const track = filterBySurvey(db.gpsTrack);
  const incidents = filterBySurvey(db.incidents);
  const avgDiam = trees.length ? Number((trees.reduce((s, t) => s + Number(t.diameterCm || 0), 0) / trees.length).toFixed(2)) : 0;
  const distM = Number(computeTrackDistance(track).toFixed(1));
  const cov = computeCoverageGrid(track, db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] }, boxSizeMeters);

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { Field: "Project", Value: "Smart Forest Rover (3-Node ESP32 Autonomous System)" },
    { Field: "Project Info", Value: PROJECT_INFO.organization },
    { Field: "Description", Value: PROJECT_INFO.subtitle },
    { Field: "Firmware Suite", Value: PROJECT_INFO.extraInfo },
    { Field: "Selected Filter", Value: activeSurveyFilter === "ALL" ? "All Surveys" : surveyNameById(activeSurveyFilter) },
    { Field: "Generated On", Value: new Date().toLocaleString() },
    { Field: "Total Trees Logged", Value: trees.length },
    { Field: "Average Trunk Diameter (cm)", Value: avgDiam },
    { Field: "Survey Coverage (%)", Value: `${cov.pct}% (${cov.visitedCount}/${cov.totalCount} cells)` },
    { Field: "Rover Distance Traveled (m)", Value: distM },
    { Field: "Operating Time (mm:ss)", Value: formatOpTime(opSeconds) },
    { Field: "Safety & PIR Events", Value: incidents.length },
    { Field: "3-Node UART Status (V36)", Value: liveTelemetry.v36 || "N/A" },
    { Field: "Tree Confidence Stats (V37)", Value: liveTelemetry.v37 || "N/A" },
    { Field: "Sensor Health (V39)", Value: liveTelemetry.v39 || "N/A" }
  ]), "Summary");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    getSurveySummaries().map(s => ({
      "Survey Session": s.name, "Date": s.startedAt, "Trees Counted": s.trees,
      "Avg Diameter (cm)": s.avgDiam, "Distance (m)": s.dist, "Coverage (%)": s.covPct, "Safety Events": s.incidents
    }))
  ), "Survey_Comparison");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    trees.length ? trees.map((t, i) => ({
      "Sr No": i + 1, "Survey": surveyNameById(t.surveyId), "Timestamp": t.timestamp, "Tree Number": t.treeNo,
      "Trunk Diameter (cm)": t.diameterCm, "Confidence": t.confidence || "HIGH", "Latitude": t.lat, "Longitude": t.lon, "Status": t.status
    })) : [{ Note: "No tree records logged yet" }]
  ), "Tree_Census");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    track.length ? track.map((p, i) => ({
      "Point #": i + 1, "Survey": surveyNameById(p.surveyId), "Timestamp": p.timestamp,
      "Latitude": p.lat, "Longitude": p.lon, "Satellites": p.sats, "Heading (deg)": p.headingDeg, "Mode": p.status
    })) : [{ Note: "No GPS track points logged yet" }]
  ), "GPS_Tracking_Log");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    incidents.length ? incidents.map((e, i) => ({
      "Event #": i + 1, "Node": e.node || inferIncidentNode(e.type, e.details),
      "Timestamp": e.timestamp, "Event Type": e.type, "Details": e.details, "Latitude": e.lat, "Longitude": e.lon
    })) : [{ Note: "No incidents recorded" }]
  ), "Safety_Incidents");

  XLSX.writeFile(wb, `Smart_Forest_Rover_Data_${todayISO()}.xlsx`);
}

// =========================================================================
// REAL MICROSOFT WORD (.docx) GENERATOR — PURE JS OOXML (OPENS ON ALL PHONES)
// =========================================================================
function xmlEsc(str) {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function crc32Bytes(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : (crc >>> 1);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipStore(files) {
  const enc = new TextEncoder();
  const localParts = [], centralParts = [];
  let offset = 0;

  files.forEach(({ name, content }) => {
    const nameBytes = enc.encode(name);
    const dataBytes = (content instanceof Uint8Array) ? content : enc.encode(content);
    const crc = crc32Bytes(dataBytes);
    const size = dataBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true); lv.setUint16(10, 0, true); lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, size, true); lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, dataBytes);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true); cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true); cv.setUint32(16, crc, true); cv.setUint32(20, size, true);
    cv.setUint32(24, size, true); cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);
    offset += lh.length + size;
  });

  const cdStart = offset;
  let cdSize = 0;
  centralParts.forEach(p => { cdSize += p.length; });

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true); ev.setUint32(12, cdSize, true); ev.setUint32(16, cdStart, true);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  localParts.forEach(p => { out.set(p, pos); pos += p.length; });
  centralParts.forEach(p => { out.set(p, pos); pos += p.length; });
  out.set(eocd, pos);
  return out;
}

function wPara(text, opts = {}) {
  const size = opts.size || 22;
  const bold = opts.bold ? "<w:b/>" : "";
  const color = opts.color ? `<w:color w:val="${opts.color}"/>` : "";
  const spaceBefore = opts.before ? ` w:before="${opts.before}"` : "";
  const spaceAfter = opts.after !== undefined ? ` w:after="${opts.after}"` : ' w:after="100"';
  return `<w:p><w:pPr><w:spacing${spaceBefore}${spaceAfter}/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${bold}${color}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
}

function wTable(headers, rows) {
  const tblPr = `<w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="9AB4A6"/><w:left w:val="single" w:sz="4" w:space="0" w:color="9AB4A6"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="9AB4A6"/><w:right w:val="single" w:sz="4" w:space="0" w:color="9AB4A6"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="C5D6CC"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="C5D6CC"/></w:tblBorders></w:tblPr>`;
  const hdrCells = headers.map(h => `<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="133A2A"/><w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar></w:tcPr>${wPara(h, { size: 18, bold: true, color: "FFFFFF", after: 0 })}</w:tc>`).join("");
  const bodyRows = rows.map((r, idx) => {
    const fill = idx % 2 === 1 ? "F2F7F4" : "FFFFFF";
    return `<w:tr>${r.map(val => `<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:tcMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tcMar></w:tcPr>${wPara(val, { size: 18, color: "1B2A22", after: 0 })}</w:tc>`).join("")}</w:tr>`;
  }).join("");
  return `<w:tbl>${tblPr}<w:tr>${hdrCells}</w:tr>${bodyRows}</w:tbl>`;
}

function exportToWordDoc() {
  const trees = filterBySurvey(db.trees);
  const track = filterBySurvey(db.gpsTrack);
  const incidents = filterBySurvey(db.incidents);
  const avgDiam = trees.length ? (trees.reduce((s, t) => s + Number(t.diameterCm || 0), 0) / trees.length).toFixed(2) : "0.00";
  const distM = computeTrackDistance(track).toFixed(1);
  const cov = computeCoverageGrid(track, db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] }, boxSizeMeters);

  const summaryTable = wTable(
    ["Trees Logged", "Avg Diameter", "Coverage (%)", "Distance (m)", "Op Time", "Safety Events"],
    [[String(trees.length), `${avgDiam} cm`, `${cov.pct}%`, `${distM} m`, formatOpTime(opSeconds), String(incidents.length)]]
  );

  const compTable = wTable(
    ["Survey", "Date", "Trees", "Avg Diam", "Distance", "Coverage", "Events"],
    getSurveySummaries().map(s => [s.name, s.startedAt, String(s.trees), `${s.avgDiam} cm`, `${s.dist} m`, `${s.covPct}%`, String(s.incidents)])
  );

  const treeData = trees.length
    ? trees.map((t, i) => [String(i + 1), surveyNameById(t.surveyId), t.timestamp, `#${t.treeNo}`, `${t.diameterCm} cm`, t.confidence || "HIGH", `${t.lat}, ${t.lon}`, t.status])
    : [["-", "-", "No tree records logged yet", "-", "-", "-", "-", "-"]];
  const treeTable = wTable(["#", "Survey", "Timestamp", "Tree No.", "Diameter", "Conf", "GPS Coords", "Status"], treeData);

  const incData = incidents.length
    ? incidents.map((e, i) => [String(i + 1), e.node || inferIncidentNode(e.type, e.details), e.timestamp, e.type, e.details])
    : [["-", "-", "No safety or wildlife incidents recorded", "-", "-"]];
  const incTable = wTable(["#", "Node", "Timestamp", "Event Type", "Details"], incData);

  const bodyXml = [
    wPara(PROJECT_INFO.title, { size: 32, bold: true, color: "133A2A", after: 60 }),
    wPara(PROJECT_INFO.subtitle, { size: 20, color: "1F5E43", after: 40 }),
    PROJECT_INFO.organization ? wPara(`Project Info: ${PROJECT_INFO.organization}`, { size: 20, bold: true, color: "1B2A22", after: 30 }) : "",
    wPara(`${PROJECT_INFO.extraInfo}  |  Generated: ${new Date().toLocaleString()}`, { size: 18, color: "52665B", after: 160 }),
    wPara("1. Mission Summary", { size: 24, bold: true, color: "1F5E43", before: 100, after: 70 }),
    summaryTable,
    wPara("2. Historical Survey Comparison", { size: 24, bold: true, color: "1F5E43", before: 200, after: 70 }),
    compTable,
    wPara("3. Tree Census Database", { size: 24, bold: true, color: "1F5E43", before: 200, after: 70 }),
    treeTable,
    wPara("4. Per-Node Safety & Wildlife Incident Log", { size: 24, bold: true, color: "1F5E43", before: 200, after: 70 }),
    incTable,
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr>`
  ].join("");

  const zipBytes = buildZipStore([
    { name: "[Content_Types].xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>` },
    { name: "_rels/.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: "word/_rels/document.xml.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>` },
    { name: "word/document.xml", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>` }
  ]);

  const blob = new Blob([zipBytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Smart_Forest_Rover_Report_${todayISO()}.docx`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
}

function exportToCsv() {
  const trees = filterBySurvey(db.trees);
  const header = "SrNo,Survey,Timestamp,TreeNo,DiameterCm,Confidence,Latitude,Longitude,Status";
  const rows = trees.map((t, i) => [i + 1, `"${surveyNameById(t.surveyId)}"`, `"${t.timestamp}"`, t.treeNo, t.diameterCm, `"${t.confidence || "HIGH"}"`, t.lat, t.lon, `"${t.status}"`].join(","));
  const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Smart_Forest_Rover_Trees_${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function backupJson() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Smart_Forest_Rover_Backup_${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

// =========================================================================
// TABLES, TABS & MASTER VIEW REFRESH
// =========================================================================
function renderTables() {
  const trees = filterBySurvey(db.trees);
  const track = filterBySurvey(db.gpsTrack);
  const incidents = filterBySurvey(db.incidents);

  document.getElementById("cntTrees").textContent = trees.length;
  document.getElementById("cntGps").textContent = track.length;
  document.getElementById("cntInc").textContent = incidents.length;

  document.getElementById("treeTableBody").innerHTML = trees.length
    ? trees.map((t, i) => `
        <tr class="clickable" data-lat="${t.lat}" data-lon="${t.lon}">
          <td>${i + 1}</td>
          <td>${surveyNameById(t.surveyId)}</td>
          <td>${t.timestamp}</td>
          <td><strong>#${t.treeNo}</strong></td>
          <td>${t.diameterCm} cm</td>
          <td><span class="conf-badge ${(t.confidence || "high").toLowerCase()}">${t.confidence || "HIGH"}</span></td>
          <td class="mono">${t.lat}</td>
          <td class="mono">${t.lon}</td>
          <td>${t.status}</td>
        </tr>`).join("")
    : `<tr><td colspan="9" class="muted">No tree records yet. Connect Blynk, click "Simulate Live Patrol", or "+ Test Tree".</td></tr>`;

  document.querySelectorAll("#treeTableBody tr.clickable").forEach(tr => {
    tr.addEventListener("click", () => {
      const lat = parseFloat(tr.dataset.lat), lon = parseFloat(tr.dataset.lon);
      if (!isNaN(lat) && !isNaN(lon)) {
        document.getElementById("tracking").scrollIntoView({ behavior: "smooth" });
        map.setView([lat, lon], 20);
      }
    });
  });

  document.getElementById("gpsTableBody").innerHTML = track.length
    ? track.slice().reverse().map((p, i) => `
        <tr>
          <td>${track.length - i}</td>
          <td>${surveyNameById(p.surveyId)}</td>
          <td>${p.timestamp}</td>
          <td class="mono">${p.lat}</td>
          <td class="mono">${p.lon}</td>
          <td>${p.sats}</td>
          <td>${p.headingDeg}&deg;</td>
          <td>${p.status}</td>
        </tr>`).join("")
    : `<tr><td colspan="8" class="muted">No GPS tracking points logged yet.</td></tr>`;

  document.getElementById("incTableBody").innerHTML = incidents.length
    ? incidents.map((e, i) => `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${e.node || inferIncidentNode(e.type, e.details)}</strong></td>
          <td>${e.timestamp}</td>
          <td><strong>${e.type}</strong></td>
          <td>${e.details}</td>
          <td class="mono">${e.lat}${e.lon ? ", " + e.lon : ""}</td>
        </tr>`).join("")
    : `<tr><td colspan="6" class="muted">No safety or wildlife incidents recorded.</td></tr>`;
}

function refreshAllViews() {
  populateSurveyDropdown();
  renderTables();
  const cov = redrawMap();
  updateAnalyticsAndKpis(cov);
  updateThreeNodeMonitor();
}

// Tabs
document.querySelectorAll(".tab").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
  });
});

// =========================================================================
// BUTTON EVENT HANDLERS
// =========================================================================
document.getElementById("surveySelect").addEventListener("change", (e) => {
  activeSurveyFilter = e.target.value;
  refreshAllViews();
});

document.getElementById("btnNewSurvey").addEventListener("click", () => {
  const num = db.surveys.length + 1;
  const id = `S${num}`;
  db.surveys.push({ id, name: `Survey #${num}`, startedAt: todayISO(), opSeconds: 0 });
  db.activeSurveyId = id;
  activeSurveyFilter = id;
  opSeconds = 0;
  saveDB();
});

document.getElementById("btnSimulate").addEventListener("click", toggleSimulation);
document.getElementById("mdSim").addEventListener("click", toggleSimulation);
document.getElementById("mdExport").addEventListener("click", exportToExcel);

document.getElementById("btnConnect").addEventListener("click", () => {
  const { server, token } = getBlynkConfig();
  if (!token) return alert("Paste your BLYNK_AUTH_TOKEN first.");
  localStorage.setItem("sfr_blynk_srv", server);
  localStorage.setItem("sfr_blynk_tok", token);
  if (isSimulating) toggleSimulation();
  if (pollTimer) clearInterval(pollTimer);
  pollBlynk();
  pollTimer = setInterval(pollBlynk, 2000);
});

document.getElementById("btnDisconnect").addEventListener("click", () => {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  isRoverOnline = false;
  document.getElementById("connBadge").innerHTML = `<span class="dot"></span>DISCONNECTED`;
  document.getElementById("connBadge").className = "pill offline";
  document.getElementById("sysMode").textContent = "STANDBY";
  updateThreeNodeMonitor();
});

document.getElementById("btnToggleAuto").addEventListener("click", async () => {
  const next = currentAutoState ? 0 : 1;
  if (await writeBlynkPin("V14", next)) setTimeout(pollBlynk, 400);
});

document.getElementById("btnReset").addEventListener("click", async () => {
  if (await writeBlynkPin("V16", 1)) {
    setTimeout(() => writeBlynkPin("V16", 0), 300);
    setTimeout(pollBlynk, 700);
  }
});

["V30", "V31", "V32", "V33", "V34"].forEach(pin => {
  document.getElementById("byp" + pin).addEventListener("click", async () => {
    const next = bypassState[pin] ? 0 : 1;
    if (await writeBlynkPin(pin, next)) {
      bypassState[pin] = next;
      updateBypassChips();
      updateThreeNodeMonitor();
      setTimeout(pollBlynk, 400);
    }
  });
});

document.getElementById("btnSendV27").addEventListener("click", async () => {
  const val = document.getElementById("v27Input").value.trim();
  if (!val) return alert("Enter coordinates or tap the map first.");
  // Also store locally as waypoint / home for instant map visualization
  const clean = val.replace(/^HOME:/i, "").trim();
  const parts = clean.split(",");
  if (parts.length === 2 && !isNaN(parseFloat(parts[0])) && !isNaN(parseFloat(parts[1]))) {
    const pt = { lat: parseFloat(parts[0]), lon: parseFloat(parts[1]) };
    if (/^HOME:/i.test(val)) db.home = pt;
    else db.waypoints.push(pt);
    saveDB();
  }
  const { token } = getBlynkConfig();
  if (token && await writeBlynkPin("V27", val)) {
    alert("Sent to Rover (V27): " + val);
    setTimeout(pollBlynk, 500);
  } else if (!token) {
    alert("Waypoint plotted on map locally. Connect Blynk Token to transmit to rover.");
  }
});

document.getElementById("btnSaveSurv").addEventListener("click", async () => {
  if (await writeBlynkPin("V27", "SAVE_SURV")) alert("Sent SAVE_SURV to Node B (NVS flash).");
});

document.getElementById("btnClearWps").addEventListener("click", async () => {
  db.waypoints = [];
  saveDB();
  const { token } = getBlynkConfig();
  if (token && await writeBlynkPin("V28", 1)) {
    setTimeout(() => writeBlynkPin("V28", 0), 300);
    alert("Cleared GPS Waypoints (V28).");
  }
});

document.getElementById("btnAddDemoRow").addEventListener("click", () => {
  const home = db.home || { lat: DEFAULT_CENTER[0], lon: DEFAULT_CENTER[1] };
  const latM = 1 / 111111;
  const lonM = 1 / (111111 * Math.cos((home.lat * Math.PI) / 180));
  const half = boxSizeMeters * 0.42;
  const lat = Number((home.lat + (Math.random() * 2 - 1) * half * latM).toFixed(6));
  const lon = Number((home.lon + (Math.random() * 2 - 1) * half * lonM).toFixed(6));
  const diam = Number((9.5 + Math.random() * 18.5).toFixed(1));
  const hdg = Number((Math.random() * 360).toFixed(1));
  const ts = new Date().toLocaleString();
  const treeNo = db.trees.length + 1;

  lastSyncAt = new Date();
  liveTelemetry.v0 = treeNo;
  liveTelemetry.v1 = filterBySurvey(db.trees).length + 1;
  liveTelemetry.v2 = diam;
  liveTelemetry.v8 = 15;
  liveTelemetry.v9 = "GPS WP 1/4 [9DOF]";
  liveTelemetry.v10 = hdg;

  const demoConf = diam > 12 ? "HIGH" : "MED";
  hwNodeState.hwConf = demoConf;
  db.trees.unshift({ surveyId: db.activeSurveyId, date: todayISO(), timestamp: ts, treeNo, diameterCm: diam, confidence: demoConf, lat, lon, status: liveTelemetry.v9 });
  db.gpsTrack.push({ surveyId: db.activeSurveyId, timestamp: ts, lat, lon, sats: 15, headingDeg: hdg, status: liveTelemetry.v9 });

  document.getElementById("kTotal").textContent = db.trees.length;
  document.getElementById("kToday").textContent = filterBySurvey(db.trees).length;
  document.getElementById("kDiam").textContent = `${diam} cm`;
  document.getElementById("kSats").textContent = "15";
  document.getElementById("kDiag").textContent = liveTelemetry.v9;
  document.getElementById("gpsCoordText").textContent = `${lat}, ${lon}`;
  setCompass(hdg);
  roverMarker.setLatLng([lat, lon]);
  map.panTo([lat, lon]);
  saveDB();
});

document.getElementById("btnClearData").addEventListener("click", () => {
  if (confirm("Clear all locally saved Surveys, Trees, GPS Tracks, and Incident logs?")) {
    db = defaultDB();
    activeSurveyFilter = "ALL";
    lastTreeCount = -1;
    opSeconds = 0;
    saveDB();
  }
});

document.getElementById("btnExportExcel").addEventListener("click", exportToExcel);
document.getElementById("btnExportDoc").addEventListener("click", exportToWordDoc);
document.getElementById("btnExportCsv").addEventListener("click", exportToCsv);
document.getElementById("btnBackupJson").addEventListener("click", backupJson);
document.getElementById("btnRestoreJson").addEventListener("click", () => document.getElementById("restoreFileInput").click());
document.getElementById("restoreFileInput").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!Array.isArray(parsed.trees)) throw new Error("Invalid backup format");
      db = Object.assign(defaultDB(), parsed);
      activeSurveyFilter = "ALL";
      saveDB();
      alert("Backup restored successfully!");
    } catch (err) {
      alert("Could not restore JSON backup: " + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = "";
});

// Live 1-second heartbeat clock (Last Sync age + Operating Timer)
clockTimer = setInterval(() => {
  if (isRoverOnline || isSimulating) {
    opSeconds++;
    document.getElementById("sysOpTime").textContent = formatOpTime(opSeconds);
    document.getElementById("kOpFoot").textContent = `Op Time: ${formatOpTime(opSeconds)}`;
  }
  if (lastSyncAt) {
    const age = Math.max(0, Math.round((Date.now() - lastSyncAt.getTime()) / 1000));
    document.getElementById("sysLastSync").textContent = `${age}s ago`;
  }
}, 1000);

// Sync custom subtitle from PROJECT_INFO
const subEl = document.getElementById("portalSubtitle");
if (subEl) subEl.textContent = PROJECT_INFO.subtitle + (PROJECT_INFO.organization ? " • " + PROJECT_INFO.organization : "");

// Boot sequence
document.getElementById("blynkServer").value = localStorage.getItem("sfr_blynk_srv") || "blr1.blynk.cloud";
document.getElementById("blynkToken").value = localStorage.getItem("sfr_blynk_tok") || "";
applyTheme(localStorage.getItem(THEME_KEY) || "dark");
applyExhibitionMode();
updateBypassChips();
initCharts();
setCompass(214.5);
refreshAllViews();
