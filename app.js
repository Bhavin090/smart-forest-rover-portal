// =========================================================================
// SMART FOREST ROVER — MODERN MISSION CONTROL & DATA PORTAL (V8.3.3)
// =========================================================================

// =========================================================================
// CUSTOMIZE YOUR EXHIBITION / REPORT INFO HERE (Replaces School & Guide)
// =========================================================================
const PROJECT_INFO = {
  title: "Smart Forest Rover — Survey & Tracking Report",
  subtitle: "Autonomous 3-Node ESP32 Forest Survey, Tree Census & Wildfire Alerting System",
  organization: "Smart Forest Rover Project Team", // Replace with your custom info or leave blank ""
  extraInfo: "Exhibition Demo • Node A V8.3.3 | Node B V7.3.3 | Node C V6.4.3"
};

const STORAGE_KEY = "sfr_modern_portal_db_v2";
const DEFAULT_CENTER = [21.412836, 73.948600]; // Default field test coordinates

let db = loadDB();
let pollTimer = null;
let lastTreeCount = -1;
let lastDiagText = "";
let lastPirState = 0;
let currentAutoState = 0;
let exhibitionMode = new URLSearchParams(window.location.search).get("public") === "1";

const bypassState = { V30: 0, V31: 1, V32: 0, V33: 0, V34: 0 };

function loadDB() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {
    console.warn("Storage read failed:", e);
  }
  return { trees: [], gpsTrack: [], incidents: [] };
}

function saveDB() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch (e) {
    console.warn("Storage write failed:", e);
  }
  renderTables();
  redrawMap();
  updateCharts();
}

// =========================================================================
// EXHIBITION MODE (?public=1 or Header Toggle)
// =========================================================================
function applyExhibitionMode() {
  const hideIds = ["controlDeck", "routeControls", "btnClearData", "btnAddDemoRow"];
  hideIds.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", exhibitionMode);
  });
  const btn = document.getElementById("btnExhibition");
  if (btn) btn.textContent = exhibitionMode ? "Exit Exhibition Mode" : "Exhibition Mode";
}
document.getElementById("btnExhibition").addEventListener("click", () => {
  exhibitionMode = !exhibitionMode;
  applyExhibitionMode();
});
applyExhibitionMode();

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
// LEAFLET SATELLITE & STREET GPS MAP
// =========================================================================
const satLayer = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, attribution: "Tiles &copy; Esri" }
);
const streetLayer = L.tileLayer(
  "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
  { maxZoom: 20, attribution: "&copy; OpenStreetMap" }
);

const map = L.map("map", { center: DEFAULT_CENTER, zoom: 18, layers: [satLayer] });

const roverMarker = L.circleMarker(DEFAULT_CENTER, {
  radius: 9,
  color: "#ffffff",
  weight: 2.5,
  fillColor: "#10b981",
  fillOpacity: 0.95
}).addTo(map).bindPopup("<strong>Smart Forest Rover</strong><br>Live Position");

const trackLine = L.polyline([], { color: "#38bdf8", weight: 3.5, opacity: 0.9 }).addTo(map);
const treeLayer = L.layerGroup().addTo(map);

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
  map.setView(roverMarker.getLatLng(), 18);
});

function redrawMap() {
  const pts = db.gpsTrack
    .filter(p => typeof p.lat === "number" && typeof p.lon === "number")
    .map(p => [p.lat, p.lon]);
  trackLine.setLatLngs(pts);

  treeLayer.clearLayers();
  db.trees.forEach(t => {
    if (typeof t.lat === "number" && typeof t.lon === "number") {
      L.circleMarker([t.lat, t.lon], {
        radius: 6.5,
        color: "#f3d999",
        weight: 2,
        fillColor: "#d97706",
        fillOpacity: 0.95
      })
        .addTo(treeLayer)
        .bindPopup(`<strong>Tree #${t.treeNo}</strong><br>Diameter: <b>${t.diameterCm} cm</b><br>${t.timestamp}`);
    }
  });
}

// =========================================================================
// CHART.JS LIVE ANALYTICS
// =========================================================================
let barChart = null;
let lineChart = null;

function initCharts() {
  if (typeof Chart === "undefined") return;
  const gridColor = "rgba(147, 179, 163, 0.14)";
  const tickColor = "#93b3a3";

  barChart = new Chart(document.getElementById("diamBarChart"), {
    type: "bar",
    data: {
      labels: ["<10 cm", "10-15 cm", "15-20 cm", "20-25 cm", ">25 cm"],
      datasets: [{
        label: "Trees",
        data: [0, 0, 0, 0, 0],
        backgroundColor: ["#059669", "#10b981", "#d4af5a", "#d97706", "#c2410c"],
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tickColor }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { stepSize: 1, color: tickColor }, grid: { color: gridColor } }
      }
    }
  });

  lineChart = new Chart(document.getElementById("diamLineChart"), {
    type: "line",
    data: {
      labels: [],
      datasets: [{
        label: "Diameter (cm)",
        data: [],
        borderColor: "#34d399",
        backgroundColor: "rgba(16, 185, 129, 0.18)",
        fill: true,
        tension: 0.35,
        pointRadius: 4,
        pointBackgroundColor: "#f3d999"
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: tickColor }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { color: tickColor }, grid: { color: gridColor } }
      }
    }
  });
}

function updateCharts() {
  const avg = db.trees.length
    ? (db.trees.reduce((s, t) => s + Number(t.diameterCm || 0), 0) / db.trees.length).toFixed(1)
    : "0.0";
  document.getElementById("avgDiamBadge").textContent = `Avg: ${avg} cm`;

  if (!barChart || !lineChart) return;

  const buckets = [0, 0, 0, 0, 0];
  db.trees.forEach(t => {
    const d = Number(t.diameterCm || 0);
    if (d < 10) buckets[0]++;
    else if (d < 15) buckets[1]++;
    else if (d < 20) buckets[2]++;
    else if (d < 25) buckets[3]++;
    else buckets[4]++;
  });
  barChart.data.datasets[0].data = buckets;
  barChart.update();

  const recent = db.trees.slice(0, 12).reverse();
  lineChart.data.labels = recent.map(t => `#${t.treeNo}`);
  lineChart.data.datasets[0].data = recent.map(t => Number(t.diameterCm || 0));
  lineChart.update();
}

// =========================================================================
// INTERACTIVE 3-NODE ESP32 ARCHITECTURE EXPLORER
// =========================================================================
const NODE_INFO = {
  A: {
    title: "Node A (V8.3.3) — Dual-Core Central Hub, Tree Counter & Cloud Gateway",
    summary: "Core 0 runs Wi-Fi & Blynk exclusively (blynkTask) with change-only delta sync to prevent TMO stalls. Core 1 bridges UART1/UART2, counts trees via Dual-IR, sweeps the 7-angle servo trunk scanner, and drives the 16x4 I2C LCD.",
    pins: [
      ["GPIO 25 / 26", "UART1 TX/RX to Node B (115200 baud)"],
      ["GPIO 32 / 33", "UART2 TX/RX to Node C (115200 baud)"],
      ["GPIO 16 / 17", "Dual-IR Tree Sensors (IR1 -> IR2 forward)"],
      ["GPIO 4", "SG90/MG90S Servo (45°–135°, 7-angle scan)"],
      ["GPIO 18 / 27", "Trunk HC-SR04 TRIG / ECHO (1k/2k divider)"],
      ["GPIO 19 & 23", "PIR Motion Sensor & Offline AUTO/RESET Button"],
      ["GPIO 21 / 22", "16x4 I2C LCD (0x27) with bus recovery"]
    ]
  },
  B: {
    title: "Node B (V7.3.3) — 50 Hz 9-DOF Sensor Fusion, Anti-Slip PID & Flame Brain",
    summary: "Fuses MPU6050 Gyro/Accel + QMC5883L Compass at 50 Hz with >30% magnetic disturbance rejection ([GYRO] mode), runs a 20 Hz PID heading-hold loop (Kp=1.85, Ki=0.45, Kd=0.30) to fight tyre slip, and monitors 3x digital flame sensors.",
    pins: [
      ["GPIO 25 / 26", "UART1 TX/RX to Node A (MOVE/FIRE/GPS/NAV)"],
      ["GPIO 16 / 17", "NEO-6M GPS Serial2 (9600 baud, HDOP <= 3.5)"],
      ["GPIO 21 / 22", "I2C Bus: MPU6050 (0x68/0x69) + QMC5883L (0x0D)"],
      ["GPIO 32 / 33 / 34", "3x Digital DO Flame Sensors (3.3V, 400ms latch)"],
      ["NVS Flash", "Persists Home Origin, Marked WPs & Surveyed Route"]
    ]
  },
  C: {
    title: "Node C (V6.4.3) — Safety Authority, 3-Stage Avoidance & 60 RPM Motor Control",
    summary: "Core 0 pings 3x HC-SR04 ultrasonics with a rolling Median-3 filter. Core 1 runs 3-stage obstacle avoidance (Backoff -> Turn -> Clear Forward), 2-stage No-TMO timeout (1.0s soft-stop, 3.5s hard-latch), and steering-headroom mixing for 60 RPM RK-500TB motors.",
    pins: [
      ["GPIO 21 / 39 (VN)", "UART1 TX/RX to Node A (10k pull-up on GPIO 39)"],
      ["GPIO 22, 25, 26", "Left 60 RPM Motor Pair (EN_L, IN1_L, IN2_L)"],
      ["GPIO 23, 27, 14", "Right 60 RPM Motor Pair (EN_R, IN1_R, IN2_R)"],
      ["GPIO 4/34, 16/35", "Front-Left & Front-Right HC-SR04 (1k/2k divider)"],
      ["GPIO 17 / 36", "Rear HC-SR04 Obstacle & Recovery Protection"],
      ["GPIO 32,33,18,19", "4x Corner Cliff IR Sensors (V31 Lab Bypass)"],
      ["GPIO 13", "NC Emergency Stop Loop (LOW = Safe, OPEN = Stop)"]
    ]
  }
};

function renderNodeDetail(key) {
  const info = NODE_INFO[key];
  document.getElementById("nodeDetailBox").innerHTML = `
    <strong style="color:#f3d999;font-size:0.95rem;">${info.title}</strong>
    <p style="font-size:0.84rem;color:#cfe4d8;margin-top:5px;">${info.summary}</p>
    <div class="pin-grid">
      ${info.pins.map(([p, d]) => `<div class="pin-item"><code>${p}</code><br/>${d}</div>`).join("")}
    </div>
  `;
}

document.querySelectorAll(".node-card").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".node-card").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    renderNodeDetail(btn.dataset.node);
  });
});
renderNodeDetail("A");

// =========================================================================
// BLYNK CLOUD REST API POLLING & COMMANDS
// =========================================================================
function getBlynkConfig() {
  const server = (document.getElementById("blynkServer").value || "blr1.blynk.cloud").trim();
  const token = (document.getElementById("blynkToken").value || "").trim();
  return { server, token, base: `https://${server}/external/api` };
}

function updateBypassChips() {
  const labels = {
    V30: "V30 Force Manual",
    V31: "V31 Cliff Bypass",
    V32: "V32 US Bypass",
    V33: "V33 Flame Bypass",
    V34: "V34 E-Stop Bypass"
  };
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

  try {
    const [onlineRes, pinsRes] = await Promise.all([
      fetch(`${base}/isHardwareConnected?token=${encodeURIComponent(token)}`),
      fetch(`${base}/get?token=${encodeURIComponent(token)}&V0&V1&V2&V4&V5&V7&V8&V9&V10&V14&V30&V31&V32&V33&V34&V35`)
    ]);
    if (!pinsRes.ok) throw new Error("HTTP " + pinsRes.status);

    const isOnline = (await onlineRes.text()).trim() === "true";
    const d = await pinsRes.json();

    const badge = document.getElementById("connBadge");
    badge.innerHTML = `<span class="dot"></span>${isOnline ? "ROVER ONLINE" : "ROVER OFFLINE"}`;
    badge.className = "pill " + (isOnline ? "online" : "offline");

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
    currentAutoState = Number(d.V14 || 0);

    ["V30", "V31", "V32", "V33", "V34"].forEach(p => {
      if (d[p] !== undefined) bypassState[p] = Number(d[p]) ? 1 : 0;
    });
    updateBypassChips();

    document.getElementById("kTotal").textContent = v0;
    document.getElementById("kToday").textContent = v1;
    document.getElementById("kDiam").textContent = `${v2.toFixed(1)} cm`;
    document.getElementById("kSats").textContent = v8;
    document.getElementById("kDiag").textContent = v9;
    document.getElementById("kRoute").textContent = v5;
    document.getElementById("kLabStat").textContent = `Safety: ${v35}`;
    document.getElementById("gpsCoordText").textContent = `Coordinates: ${v7 || "Waiting for GPS fix..."}`;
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
      const pLat = parseFloat(parts[0]);
      const pLon = parseFloat(parts[1]);
      if (!isNaN(pLat) && !isNaN(pLon) && (Math.abs(pLat) > 0.001 || Math.abs(pLon) > 0.001)) {
        lat = pLat;
        lon = pLon;
        roverMarker.setLatLng([lat, lon]);
        map.panTo([lat, lon]);

        const prev = db.gpsTrack[db.gpsTrack.length - 1];
        if (!prev || Math.abs(prev.lat - lat) > 0.00001 || Math.abs(prev.lon - lon) > 0.00001) {
          db.gpsTrack.push({
            timestamp: new Date().toLocaleString(),
            lat,
            lon,
            sats: v8,
            headingDeg: Number(v10.toFixed(1)),
            status: v9
          });
          saveDB();
        }
      }
    }

    // Auto-log verified tree
    if (lastTreeCount >= 0 && v0 > lastTreeCount) {
      db.trees.unshift({
        timestamp: new Date().toLocaleString(),
        treeNo: v0,
        diameterCm: Number(v2.toFixed(2)),
        lat: lat !== null ? lat : DEFAULT_CENTER[0],
        lon: lon !== null ? lon : DEFAULT_CENTER[1],
        status: v9
      });
      saveDB();
    }
    lastTreeCount = v0;

    // Auto-log Fire / Fault
    if ((v9.includes("FIRE") || v9.includes("FAULT")) && v9 !== lastDiagText) {
      db.incidents.unshift({
        timestamp: new Date().toLocaleString(),
        type: v9.includes("FIRE") ? "WILDFIRE ALERT" : "SAFETY FAULT",
        details: v9,
        lat: lat !== null ? lat : "",
        lon: lon !== null ? lon : ""
      });
      saveDB();
    }
    lastDiagText = v9;

    // Auto-log PIR rising edge
    if (v4 === 1 && lastPirState === 0) {
      db.incidents.unshift({
        timestamp: new Date().toLocaleString(),
        type: "WILDLIFE MOTION (PIR)",
        details: "PIR sensor triggered on Node A (GPIO 19)",
        lat: lat !== null ? lat : "",
        lon: lon !== null ? lon : ""
      });
      saveDB();
    }
    lastPirState = v4;
  } catch (err) {
    console.error("Blynk poll error:", err);
    const badge = document.getElementById("connBadge");
    badge.innerHTML = `<span class="dot"></span>API ERROR`;
    badge.className = "pill offline";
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
// EXPORTS: EXCEL (.xlsx), EDITABLE WORD (.doc), CSV (.csv)
// =========================================================================
function exportToExcel() {
  if (typeof XLSX === "undefined") {
    alert("Excel library failed to load. Please check internet connection.");
    return;
  }
  const wb = XLSX.utils.book_new();
  const avgDiam = db.trees.length
    ? Number((db.trees.reduce((s, t) => s + Number(t.diameterCm || 0), 0) / db.trees.length).toFixed(2))
    : 0;

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { Field: "Project", Value: "Smart Forest Rover (3-Node ESP32 Autonomous System)" },
    { Field: "Project Info", Value: PROJECT_INFO.organization },
    { Field: "Description", Value: PROJECT_INFO.subtitle },
    { Field: "Firmware Suite", Value: "Node A V8.3.3 | Node B V7.3.3 | Node C V6.4.3" },
    { Field: "Generated On", Value: new Date().toLocaleString() },
    { Field: "Total Trees Logged", Value: db.trees.length },
    { Field: "Average Trunk Diameter (cm)", Value: avgDiam },
    { Field: "GPS Track Points", Value: db.gpsTrack.length },
    { Field: "Safety & PIR Events", Value: db.incidents.length }
  ]), "Summary");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    db.trees.length ? db.trees.map((t, i) => ({
      "Sr No": i + 1, "Timestamp": t.timestamp, "Tree Number": t.treeNo,
      "Trunk Diameter (cm)": t.diameterCm, "Latitude": t.lat, "Longitude": t.lon, "Status": t.status
    })) : [{ Note: "No tree records logged yet" }]
  ), "Tree_Census");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    db.gpsTrack.length ? db.gpsTrack.map((p, i) => ({
      "Point #": i + 1, "Timestamp": p.timestamp, "Latitude": p.lat, "Longitude": p.lon,
      "Satellites": p.sats, "Heading (deg)": p.headingDeg, "Mode": p.status
    })) : [{ Note: "No GPS track points logged yet" }]
  ), "GPS_Tracking_Log");

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    db.incidents.length ? db.incidents.map((e, i) => ({
      "Event #": i + 1, "Timestamp": e.timestamp, "Event Type": e.type,
      "Details": e.details, "Latitude": e.lat, "Longitude": e.lon
    })) : [{ Note: "No incidents recorded" }]
  ), "Safety_Incidents");

  XLSX.writeFile(wb, `Smart_Forest_Rover_Data_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// =========================================================================
// REAL MICROSOFT WORD (.docx) GENERATOR — PURE JS OOXML (OPENS ON ALL PHONES)
// =========================================================================
function xmlEsc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function crc32Bytes(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : (crc >>> 1);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipStore(files) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  files.forEach(({ name, content }) => {
    const nameBytes = enc.encode(name);
    const dataBytes = (content instanceof Uint8Array) ? content : enc.encode(content);
    const crc = crc32Bytes(dataBytes);
    const size = dataBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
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
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);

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

  const hdrCells = headers.map(h =>
    `<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="133A2A"/><w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>${wPara(h, { size: 19, bold: true, color: "FFFFFF", after: 0 })}</w:tc>`
  ).join("");

  const bodyRows = rows.map((r, idx) => {
    const fill = idx % 2 === 1 ? "F2F7F4" : "FFFFFF";
    const cells = r.map(val =>
      `<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/><w:tcMar><w:top w:w="65" w:type="dxa"/><w:bottom w:w="65" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar></w:tcPr>${wPara(val, { size: 19, color: "1B2A22", after: 0 })}</w:tc>`
    ).join("");
    return `<w:tr>${cells}</w:tr>`;
  }).join("");

  return `<w:tbl>${tblPr}<w:tr>${hdrCells}</w:tr>${bodyRows}</w:tbl>`;
}

function exportToWordDoc() {
  const avgDiam = db.trees.length
    ? (db.trees.reduce((s, t) => s + Number(t.diameterCm || 0), 0) / db.trees.length).toFixed(2)
    : "0.00";

  const summaryTable = wTable(
    ["Total Trees Logged", "Average Trunk Diameter", "GPS Track Points", "Safety / PIR Events"],
    [[String(db.trees.length), `${avgDiam} cm`, String(db.gpsTrack.length), String(db.incidents.length)]]
  );

  const treeData = db.trees.length
    ? db.trees.map((t, i) => [String(i + 1), t.timestamp, `#${t.treeNo}`, `${t.diameterCm} cm`, String(t.lat), String(t.lon), t.status])
    : [["-", "No tree records logged yet", "-", "-", "-", "-", "-"]];
  const treeTable = wTable(["#", "Timestamp", "Tree No.", "Diameter", "Latitude", "Longitude", "Status"], treeData);

  const gpsData = db.gpsTrack.length
    ? db.gpsTrack.slice(-50).map((p, i) => [String(i + 1), p.timestamp, String(p.lat), String(p.lon), String(p.sats), `${p.headingDeg} deg`, p.status])
    : [["-", "No GPS tracking points logged yet", "-", "-", "-", "-", "-"]];
  const gpsTable = wTable(["#", "Timestamp", "Latitude", "Longitude", "Sats", "Heading", "Mode"], gpsData);

  const incData = db.incidents.length
    ? db.incidents.map((e, i) => [String(i + 1), e.timestamp, e.type, e.details, `${e.lat}${e.lon ? ", " + e.lon : ""}`])
    : [["-", "No safety or wildlife incidents recorded", "-", "-", "-"]];
  const incTable = wTable(["#", "Timestamp", "Event Type", "Details", "GPS Location"], incData);

  const bodyXml = [
    wPara(PROJECT_INFO.title, { size: 32, bold: true, color: "133A2A", after: 60 }),
    wPara(PROJECT_INFO.subtitle, { size: 21, color: "1F5E43", after: 40 }),
    PROJECT_INFO.organization ? wPara(`Project Info: ${PROJECT_INFO.organization}`, { size: 20, bold: true, color: "1B2A22", after: 30 }) : "",
    wPara(`${PROJECT_INFO.extraInfo}  |  Generated: ${new Date().toLocaleString()}`, { size: 18, color: "52665B", after: 180 }),

    wPara("1. Survey Summary", { size: 25, bold: true, color: "1F5E43", before: 120, after: 80 }),
    summaryTable,

    wPara("2. Tree Census Database", { size: 25, bold: true, color: "1F5E43", before: 220, after: 80 }),
    treeTable,

    wPara("3. Recent GPS Tracking Points (Latest 50)", { size: 25, bold: true, color: "1F5E43", before: 220, after: 80 }),
    gpsTable,

    wPara("4. Safety & Wildlife Incident Log", { size: 25, bold: true, color: "1F5E43", before: 220, after: 80 }),
    incTable,

    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>`
  ].join("");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}</w:body>
</w:document>`;

  const zipBytes = buildZipStore([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: relsXml },
    { name: "word/_rels/document.xml.rels", content: docRelsXml },
    { name: "word/document.xml", content: documentXml }
  ]);

  const blob = new Blob([zipBytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Smart_Forest_Rover_Report_${new Date().toISOString().slice(0, 10)}.docx`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}

function exportToCsv() {
  const header = "SrNo,Timestamp,TreeNo,DiameterCm,Latitude,Longitude,Status";
  const rows = db.trees.map((t, i) =>
    [i + 1, `"${t.timestamp}"`, t.treeNo, t.diameterCm, t.lat, t.lon, `"${t.status}"`].join(",")
  );
  const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Smart_Forest_Rover_Trees_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// =========================================================================
// TABLES, TABS & BUTTON EVENTS
// =========================================================================
function renderTables() {
  document.getElementById("cntTrees").textContent = db.trees.length;
  document.getElementById("cntGps").textContent = db.gpsTrack.length;
  document.getElementById("cntInc").textContent = db.incidents.length;

  document.getElementById("treeTableBody").innerHTML = db.trees.length
    ? db.trees.map((t, i) => `<tr><td>${i + 1}</td><td>${t.timestamp}</td><td><strong>#${t.treeNo}</strong></td><td>${t.diameterCm} cm</td><td class="mono">${t.lat}</td><td class="mono">${t.lon}</td><td>${t.status}</td></tr>`).join("")
    : `<tr><td colspan="7" class="muted">No tree records yet. Connect Blynk or click "+ Add Test Tree".</td></tr>`;

  document.getElementById("gpsTableBody").innerHTML = db.gpsTrack.length
    ? db.gpsTrack.slice().reverse().map((p, i) => `<tr><td>${db.gpsTrack.length - i}</td><td>${p.timestamp}</td><td class="mono">${p.lat}</td><td class="mono">${p.lon}</td><td>${p.sats}</td><td>${p.headingDeg}&deg;</td><td>${p.status}</td></tr>`).join("")
    : `<tr><td colspan="7" class="muted">No GPS tracking points logged yet.</td></tr>`;

  document.getElementById("incTableBody").innerHTML = db.incidents.length
    ? db.incidents.map((e, i) => `<tr><td>${i + 1}</td><td>${e.timestamp}</td><td><strong>${e.type}</strong></td><td>${e.details}</td><td class="mono">${e.lat}${e.lon ? ", " + e.lon : ""}</td></tr>`).join("")
    : `<tr><td colspan="5" class="muted">No safety or wildlife incidents recorded.</td></tr>`;
}

document.querySelectorAll(".tab").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
  });
});

document.getElementById("btnConnect").addEventListener("click", () => {
  const { server, token } = getBlynkConfig();
  if (!token) return alert("Paste your BLYNK_AUTH_TOKEN first.");
  localStorage.setItem("sfr_blynk_srv", server);
  localStorage.setItem("sfr_blynk_tok", token);
  if (pollTimer) clearInterval(pollTimer);
  pollBlynk();
  pollTimer = setInterval(pollBlynk, 2000);
});

document.getElementById("btnDisconnect").addEventListener("click", () => {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  const badge = document.getElementById("connBadge");
  badge.innerHTML = `<span class="dot"></span>DISCONNECTED`;
  badge.className = "pill offline";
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
      setTimeout(pollBlynk, 400);
    }
  });
});

document.getElementById("btnSendV27").addEventListener("click", async () => {
  const val = document.getElementById("v27Input").value.trim();
  if (!val) return alert("Enter coordinates or tap the map first.");
  if (await writeBlynkPin("V27", val)) {
    alert("Sent to Rover (V27): " + val);
    setTimeout(pollBlynk, 500);
  }
});

document.getElementById("btnSaveSurv").addEventListener("click", async () => {
  if (await writeBlynkPin("V27", "SAVE_SURV")) {
    alert("Sent SAVE_SURV to Node B (saves current waypoints to NVS flash).");
  }
});

document.getElementById("btnClearWps").addEventListener("click", async () => {
  if (await writeBlynkPin("V28", 1)) {
    setTimeout(() => writeBlynkPin("V28", 0), 300);
    alert("Cleared GPS Waypoints (V28).");
  }
});

document.getElementById("btnAddDemoRow").addEventListener("click", () => {
  const n = db.trees.length + 1;
  const lat = Number((DEFAULT_CENTER[0] + (Math.random() - 0.5) * 0.00045).toFixed(6));
  const lon = Number((DEFAULT_CENTER[1] + (Math.random() - 0.5) * 0.00045).toFixed(6));
  const diam = Number((9 + Math.random() * 19).toFixed(1));
  const hdg = Number((Math.random() * 360).toFixed(1));
  const ts = new Date().toLocaleString();

  db.trees.unshift({ timestamp: ts, treeNo: n, diameterCm: diam, lat, lon, status: "GPS WP 1/4 [9DOF]" });
  db.gpsTrack.push({ timestamp: ts, lat, lon, sats: 15, headingDeg: hdg, status: "GPS WP 1/4 [9DOF]" });

  document.getElementById("kTotal").textContent = db.trees.length;
  document.getElementById("kToday").textContent = db.trees.length;
  document.getElementById("kDiam").textContent = `${diam} cm`;
  document.getElementById("kSats").textContent = "15";
  document.getElementById("kDiag").textContent = "GPS WP 1/4 [9DOF]";
  document.getElementById("gpsCoordText").textContent = `Coordinates: ${lat}, ${lon}`;
  setCompass(hdg);
  roverMarker.setLatLng([lat, lon]);
  map.panTo([lat, lon]);
  saveDB();
});

document.getElementById("btnClearData").addEventListener("click", () => {
  if (confirm("Clear all locally saved Tree, GPS, and Incident logs?")) {
    db = { trees: [], gpsTrack: [], incidents: [] };
    lastTreeCount = -1;
    saveDB();
  }
});

document.getElementById("btnExportExcel").addEventListener("click", exportToExcel);
document.getElementById("btnExportDoc").addEventListener("click", exportToWordDoc);
document.getElementById("btnExportCsv").addEventListener("click", exportToCsv);

// Sync custom subtitle from PROJECT_INFO
const subEl = document.getElementById("portalSubtitle");
if (subEl) subEl.textContent = PROJECT_INFO.subtitle + (PROJECT_INFO.organization ? " • " + PROJECT_INFO.organization : "");

// Initialize on load
document.getElementById("blynkServer").value = localStorage.getItem("sfr_blynk_srv") || "blr1.blynk.cloud";
document.getElementById("blynkToken").value = localStorage.getItem("sfr_blynk_tok") || "";
updateBypassChips();
initCharts();
renderTables();
redrawMap();
updateCharts();
setCompass(214.5);
