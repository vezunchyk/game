// ============================================================================
// scripts/build-map.mjs
// Експорт TileWeaver (.json) -> файли гри. Порядок малювання, позиціювання і рух рахує ЯДРО (core/), тому тут лише
// підготовка даних у тому вигляді, який ядро чекає (див. core/README.md, «Контракт даних»):
//   public/assets/map.json          — для КЛІЄНТА: project (тайли з розмірами картинок, папки з тегами), розміщення, двері
//   public/assets/tiles/*.png       — картинки тайлів (замість base64 у json)
//   data/server-map.json            — для СЕРВЕРА: колізії й зони переходів у форматі редактора, колізії кадрів дверей, зони дверей, спавни
//   public/assets/debug-collisions.json — лише для ?debug
// Запуск:  npm run build-map -- шлях/до/tileweaver_Map.json
//
// Єдине, що збірка додає від себе: автоколізія стін/огорожі/стовпів за видом папки (map-src/folder-kinds.json) —
// вона лише додається до списку колізій редактора, а рухом після цього керує тільки core/movement.js.
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { decodePng, axisFromPicture, groundPoint, bottomHalfAxes } from "./lib/png.mjs";
import { wallBands, pillarPoly } from "./lib/autocollide.mjs";
import { classifyTile } from "./lib/folder-kinds.mjs";

const require = createRequire(import.meta.url);
const TWGeometry = require("../core/geometry.js");

const src = process.argv[2];
if (!src) {
  console.error("Використання: npm run build-map -- <tileweaver.json>");
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(src, "utf8"));

const OUT_TILES = "public/assets/tiles";
fs.mkdirSync("data", { recursive: true });
const pngOut = []; // файли пишемо ЛИШЕ в кінці й лише якщо перевірки пройшли
const errors = [], warnings = [];

const grid = { gridType: raw.gridType, cellSize: raw.cellSize || 64 };
const FLOOR_H = raw.floorH > 0 ? raw.floorH : 64;
const DOOR_ZONE_NAME = "двері"; // назва області (areas) в редакторі, що є зоною дверей
const DOOR_TAG = "двері"; // тег (на розміщенні, тайлі чи папці), що робить тайл дверима: 2 кадри, 1 — закриті, 2 — відчинені
const FLOOR_TAG = "підлога";
const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");

const folderById = new Map((raw.tileFolders || []).map((f) => [f.id, f]));
const floorOfPlacement = (p) => (p.isRoof ? 1000 : Number.isFinite(p.floor) && p.floor >= 1 ? Math.min(15, Math.floor(p.floor)) : 1);

/** Теги тайла і всіх його папок вгору (власний тег першим). */
function tileTags(t) {
  const list = [t.tag];
  for (let fid = t.folderId, n = 0; fid && folderById.has(fid) && n < 50; n++) { list.push(folderById.get(fid).tag); fid = folderById.get(fid).parentId; }
  return list;
}

// --- 0. Старий експорт: поверхи 2+ збережені вже піднятими (y - H*(floor-1)) -------------------
// Ядро чекає КЛІТИНКИ: тайл групи й колізії поверху N лежать у площині землі, а піднімає їх на H*(N-1) вже малювання.
// Визначаємо за самою картою: ромби підлоги поверху 2 стоять на H вище за ромби поверху 1 (старий експорт) чи на тих самих місцях (новий).
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function detectLifted() {
  if (process.env.LEGACY_LIFT === "1") return true;
  if (process.env.LEGACY_LIFT === "0") return false;
  const byGroup = new Map();
  for (const p of raw.placements) {
    const t = raw.tiles[p.tileId];
    if (!t || !p.group || p.isRoof || !tileTags(t).concat([p.tag]).some((v) => norm(v) === FLOOR_TAG)) continue;
    const f = floorOfPlacement(p);
    if (f > 2) continue;
    const g = byGroup.get(p.group) || byGroup.set(p.group, { 1: [], 2: [] }).get(p.group);
    g[f].push(p.y);
  }
  let lifted = 0, flat = 0;
  for (const g of byGroup.values()) {
    if (!g[1].length || !g[2].length) continue;
    const d = median(g[1]) - median(g[2]);
    if (Math.abs(d - FLOOR_H) <= FLOOR_H * 0.25) lifted++;
    else if (Math.abs(d) <= FLOOR_H * 0.25) flat++;
  }
  if (!lifted && !flat) return false;
  return lifted > flat;
}
const LIFTED = detectLifted();
/** Зсув Y (px), що переводить координати поверху N зі старого експорту в клітинки. */
const unlift = (floor) => (LIFTED ? FLOOR_H * (Math.max(1, floor) - 1) : 0);
if (LIFTED) warnings.push(`карта з ПІДНЯТИМИ поверхами (старий експорт): координати поверхів 2+ переведено в клітинки (+${FLOOR_H}·(поверх−1) по Y). Новий експорт редактора переводу не потребує.`);

function shiftShape(c, dy) {
  const o = { ...c };
  if (Array.isArray(c.pts)) o.pts = c.pts.map((q) => ({ x: q.x, y: q.y + dy }));
  if (c.shape === "rect") { o.y0 = c.y0 + dy; o.y1 = c.y1 + dy; }
  if (c.shape === "circle") o.y = c.y + dy;
  return o;
}

// --- 1. Тайли, які реально використані на карті ----------------------------
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
const kindsFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../map-src/folder-kinds.json");
const cfg = JSON.parse(fs.readFileSync(kindsFile, "utf8"));
const AXIS_NAME = ["невідомо", "L", "R"];

const usedIds = new Set(raw.placements.map((p) => p.tileId));
const tiles = {};   // ядро: тайл як у редакторі + w, h
const auto = {};    // лише для автоколізії: вид, вісь, форма низу
for (const id of usedIds) {
  const t = raw.tiles[id];
  if (!t) continue;
  const buf = Buffer.from(t.dataURL.split(",")[1], "base64");
  pngOut.push([id, buf]);
  const { w, h } = pngSize(buf);
  const ct = { w, h };
  for (const k of ["pivotX", "pivotY", "anchor", "edgeAnchorT", "gridAnchor", "ancDx", "ancDy", "animFrames", "animFrameMs", "animLoop", "tag", "folderId"]) {
    if (t[k] != null) ct[k] = t[k];
  }
  const pv0 = TWGeometry.tilePivot(t);
  if (Array.isArray(t.frames) && t.frames.length) {
    ct.frames = t.frames.map((fr) => ({ x: fr.x, w: fr.w, pivotX: Number.isFinite(fr.pivotX) ? fr.pivotX : pv0.x, pivotY: Number.isFinite(fr.pivotY) ? fr.pivotY : pv0.y }));
  }
  tiles[id] = ct;

  // Вид, вісь і форма низу — тільки для автоколізії стін (див. map-src/folder-kinds.json).
  const frames = t.animFrames ? Number(t.animFrames) : 1;
  const info = classifyTile(t, folderById, cfg);
  const label = `${id} «${t.name ?? ""}» (${[...info.chain].reverse().join("/") || "без папки"})`;
  let kind = info.kind;
  if (!kind) {
    const msg = `тайл ${label} використаний на карті, але його папки немає в map-src/folder-kinds.json`;
    if (cfg.strictKinds || process.env.STRICT_KINDS === "1") errors.push(msg);
    else { kind = cfg.defaultKind || "prop"; warnings.push(`${msg} — взято вид «${kind}»`); }
  }
  const png = decodePng(buf);
  const gp = groundPoint(png, w / frames) || { bx: w / frames / 2, by: h };
  const pic = axisFromPicture(png, w / frames);
  const byShade = info.shade ? cfg.axisByShade[info.shade] : 0;
  const axis = pic || byShade || 0;
  if (cfg.axisKinds.includes(kind)) {
    if (pic && byShade && pic !== byShade) {
      errors.push(`тайл ${label}: картинка має вісь ${AXIS_NAME[pic]}, а папка «${info.shade === "light" ? "Світлі" : "Темні"}» вимагає ${AXIS_NAME[byShade]} — тайл у не тій папці`);
    } else if (!axis && !info.axisless) {
      warnings.push(`тайл ${label}: не вдалося визначити вісь (і це не кут) — малюватиметься як кут`);
    }
  }
  auto[id] = { kind, axis, gbx: gp.bx, gby: gp.by, ha: bottomHalfAxes(png, w / frames) };
}

// --- 2. Двері: колізії кадрів і зони беруть З РЕДАКТОРА -----------------------
const polyCenter = (pts) => [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segmentsCross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}
function polysOverlap(a, b) {
  if (a.some(([x, y]) => pointInPoly(x, y, b)) || b.some(([x, y]) => pointInPoly(x, y, a))) return true;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  }
  return false;
}
function convexHull(points) {
  const pts = [...new Map(points.map((q) => [q.join(","), q])).values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(pts), ...half([...pts].reverse())];
}
const frameCollByPlacement = new Map(); // placementId -> [кадр0: [полігон...], кадр1: [...]]
for (const c of raw.frameCollisions || []) {
  if (c.shape !== "poly" || !c.placementId || !Number.isInteger(c.frame) || !Array.isArray(c.pts) || c.pts.length < 3) continue;
  if (!frameCollByPlacement.has(c.placementId)) frameCollByPlacement.set(c.placementId, []);
  const byFrame = frameCollByPlacement.get(c.placementId);
  (byFrame[c.frame] ||= []).push(c.pts.map((q) => [q.x, q.y]));
}
const doorZones = (raw.areas || [])
  .filter((a) => a.shape === "poly" && Array.isArray(a.pts) && a.pts.length >= 3 && norm(a.name) === DOOR_ZONE_NAME)
  .map((a) => a.pts.map((q) => [q.x, q.y]));

// --- 3. Розміщення ----------------------------------------------------------
const placements = [];          // для клієнта (і ядра): розміщення в КЛІТИНКАХ
const doors = [];               // { id, floor, cx, cy, closed, open, zone } (клітинки)
const doorPlacements = [];      // для сервера: мінімальні розміщення дверей (індекс колізій кадрів)
const autoPolys = [];           // автоколізія: { id, floor, pts }
const warnedNoCollision = new Set();
const missingTiles = new Map();
const seen = new Set();
let dupPlacements = 0, anyFloorTag = false;
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
const cc = cfg.collision || {};

for (const praw of raw.placements) {
  const ct = tiles[praw.tileId];
  if (!ct) { missingTiles.set(praw.tileId, (missingTiles.get(praw.tileId) || 0) + 1); continue; }
  const dupKey = [praw.tileId, praw.x, praw.y, praw.z, praw.layerId, praw.flipX ? 1 : 0, praw.flipY ? 1 : 0, praw.isRoof ? 1 : 0].join("|");
  if (seen.has(dupKey)) { dupPlacements++; continue; }
  seen.add(dupKey);

  const fl = floorOfPlacement(praw);
  const p = { id: praw.id, tileId: praw.tileId, x: praw.x, y: praw.y };
  if (LIFTED && praw.group && !praw.isRoof && fl >= 2) p.y += unlift(fl);
  if (praw.z) p.z = praw.z;
  if (praw.group) p.group = praw.group;
  if (Number.isFinite(praw.floor) && praw.floor >= 1) p.floor = Math.min(15, Math.floor(praw.floor));
  if (praw.isRoof) p.isRoof = true;
  if (praw.tag) p.tag = praw.tag;
  if (praw.shadowOf) p.shadowOf = praw.shadowOf;
  if (praw.flipX) p.flipX = true;
  if (praw.flipY) p.flipY = true;
  if (praw.scaleX != null && praw.scaleX !== 1) p.scaleX = praw.scaleX;
  if (praw.scaleY != null && praw.scaleY !== 1) p.scaleY = praw.scaleY;
  if (praw.rotation || praw.skewX) console.warn(`УВАГА: ${praw.id} має поворот/нахил — гра це не підтримує`);
  placements.push(p);

  const rawTile = raw.tiles[praw.tileId];
  const tags = [...tileTags(rawTile), praw.tag];
  if (!praw.isRoof && tags.some((v) => norm(v) === FLOOR_TAG)) anyFloorTag = true;

  // Рамка: ядро рахує піднятою на поверх; для автоколізії й дверей потрібна непіднята (клітинка).
  const bb = TWGeometry.bbox(grid, ct, p, FLOOR_H);
  const lift = TWGeometry.lift(p, FLOOR_H);
  minX = Math.min(minX, bb.x0); minY = Math.min(minY, bb.y0); maxX = Math.max(maxX, bb.x1); maxY = Math.max(maxY, bb.y1);

  // Двері
  let isDoor = false;
  if (tags.some((v) => norm(v) === DOOR_TAG) && !praw.isRoof) {
    const label = `${praw.id ?? praw.tileId} (тайл ${praw.tileId} «${rawTile.name ?? ""}»)`;
    const byFrame = (praw.id && frameCollByPlacement.get(praw.id)) || [];
    if (!ct.frames || ct.frames.length !== 2) warnings.push(`двері ${label}: потрібен тайл рівно з 2 кадрами (1 — закриті, 2 — відчинені); гра ці двері пропускає`);
    else if (!praw.id) warnings.push(`двері ${label}: у розміщення нема id — стан дверей не вдасться зберегти; пропущено`);
    else if (!byFrame[0]?.length || !byFrame[1]?.length) warnings.push(`двері ${label}: у редакторі нема колізії для ${!byFrame[0]?.length ? "кадру 1 (закриті)" : "кадру 2 (відчинені)"} — двері пропущено`);
    else {
      const [cx, cy] = polyCenter(byFrame[0].flat());
      doors.push({ id: praw.id, tileId: praw.tileId, px: p.x, py: p.y, floor: fl, cx, cy, closed: byFrame[0], open: byFrame[1], zone: [], group: praw.group });
      isDoor = true;
    }
  }

  // Автоколізія за видом папки: стіни/огорожа — смуга за лінією основи, кути — за формою низу; стовпи — коло.
  const a = auto[praw.tileId];
  if (!isDoor && a && !praw.isRoof) {
    const x0 = Math.round(bb.x0), y0 = Math.round(bb.y0 + lift);
    const fw = bb.w;
    const pvx = x0 + fw * bb.pv.x;
    let gx = x0 + a.gbx;
    const gy = y0 + a.gby;
    if (p.flipX) gx = 2 * pvx - gx;
    const lvl = Math.max(1, fl);
    if (a.kind === "wall" || a.kind === "fence") {
      if (!a.axis && !a.ha[0] && !a.ha[1]) warnedNoCollision.add(`${praw.tileId} «${rawTile.name ?? ""}»`);
      const halves = a.axis ? [a.axis, a.axis] : a.ha;
      wallBands(gx, gy, fw, halves, !!p.flipX, (cc[a.kind] || { thickness: 8 }).thickness).forEach((pts, i) =>
        autoPolys.push({ id: `auto:${praw.id ?? praw.tileId}:${i}`, floor: lvl, pts }));
    } else if (a.kind === "pillar") {
      autoPolys.push({ id: `auto:${praw.id ?? praw.tileId}`, floor: lvl, pts: pillarPoly(gx, gy, (cc.pillar || { radius: 5 }).radius) });
    }
  }
}

// Зони дверей: область «двері» з редактора, що перетинає колізію дверей (будь-якого кадру), належить цим дверям.
// Немає такої області — запасна зона: опукла оболонка колізій обох кадрів плюс запас на розмір ніг.
// Усе ще в тих координатах, що в експорті (до переведення поверхів у клітинки), тож перетин чесний.
const zonePad = (cc.door || {}).zonePad || [6, 3];
for (const d of doors) {
  const own = [...d.closed, ...d.open];
  d.zone = doorZones.filter((z) => own.some((dp) => polysOverlap(z, dp)));
  if (!d.zone.length) {
    const pts = own.flat().flatMap(([x, y]) => [[x - zonePad[0], y - zonePad[1]], [x + zonePad[0], y - zonePad[1]], [x + zonePad[0], y + zonePad[1]], [x - zonePad[0], y + zonePad[1]]]);
    d.zone = [convexHull(pts)];
    warnings.push(`двері ${d.id}: у редакторі нема області «${DOOR_ZONE_NAME}», що перетинає колізію дверей — зону побудовано автоматично`);
  }
  // Старий експорт: колізії й зона дверей поверху N теж піднято — повертаємо в клітинки.
  const dy = unlift(d.floor);
  if (dy) {
    const sh = (list) => list.map((poly) => poly.map(([x, y]) => [x, y + dy]));
    d.closed = sh(d.closed); d.open = sh(d.open); d.zone = sh(d.zone); d.cy += dy;
  }
  d.cx = Math.round(d.cx * 10) / 10; d.cy = Math.round(d.cy * 10) / 10;
}

// --- 4. Межі світу: за розміщеними тайлами + відступ -----------------------
const PAD = 16;
const bounds = { minX: Math.round(minX + PAD), minY: Math.round(minY + PAD), maxX: Math.round(maxX - PAD), maxY: Math.round(maxY - PAD) };

// --- 5. Колізії: редактор (solid і floorTransition) + автоколізія -------------
const collisions = [];
for (const c of raw.collisions || []) {
  if (c.type === "floorTransition") {
    collisions.push(shiftShape(c, unlift(c.onFloor ?? c.fromFloor ?? 1)));
  } else if ((c.type || "solid") === "solid") {
    const f = Number.isFinite(c.onFloor) && c.onFloor >= 1 ? Math.floor(c.onFloor) : 1;
    collisions.push({ ...shiftShape(c, unlift(f)), type: "solid", onFloor: f });
  } else if (c.type === "trigger" && Number.isFinite(c.floor)) {
    warnings.push(`колізія ${c.id}: тригер зі зміною поверху більше не підтримується — використай зону типу «floorTransition» (ядро: core/movement.js)`);
  }
}
for (const ap of autoPolys) collisions.push({ id: ap.id, shape: "poly", type: "solid", onFloor: ap.floor, auto: true, pts: ap.pts.map(([x, y]) => ({ x, y })) });
{ // однакові багатокутники (ручні й авто) — зайве: лишаємо перший
  const sig = (c) => (c.type === "floorTransition" ? "T" + (c.onFloor ?? 1) : "S" + c.onFloor) + JSON.stringify(Array.isArray(c.pts) ? c.pts.map((q) => [Math.round(q.x * 10), Math.round(q.y * 10)]) : c);
  const seenC = new Set(); let dup = 0;
  for (let i = collisions.length - 1; i >= 0; i--) {
    const k = sig(collisions[i]);
    if (seenC.has(k)) { collisions.splice(i, 1); dup++; } else seenC.add(k);
  }
  if (dup) console.log(`Прибрано однакових колізій: ${dup}`);
}
const transitions = collisions.filter((c) => c.type === "floorTransition");
const solids = collisions.filter((c) => c.type === "solid");

// Перевірка переходів між поверхами: зони двох поверхів мають торкатись або перекриватись, інакше поверх не зміниться.
const zoneFrom = (z) => (z.fromFloor ? z.fromFloor : z.onFloor || 1);
const polyOf = (z) => (z.pts || []).map((q) => [q.x, q.y]);
for (const t of transitions) {
  const partner = transitions.some((o) => o !== t && o.toFloor === zoneFrom(t) && zoneFrom(o) === (t.toFloor ?? 0) && polysOverlap(polyOf(t), polyOf(o)));
  if (!partner) warnings.push(`зона переходу ${t.id} (${zoneFrom(t)}→${t.toFloor}) не торкається зони-пари: поверх через неї не зміниться`);
}

const spawns = (raw.spawns || []).map((s) => ({ x: s.x, y: s.y }));

if (missingTiles.size) warnings.push(`${[...missingTiles.values()].reduce((a, b) => a + b, 0)} розміщень посилаються на тайли, яких немає у файлі карти (${[...missingTiles.keys()].join(", ")}) — вони НЕ потрапили в гру. Експорт редактора не віддав для них картинок.`);
if (!anyFloorTag) warnings.push("У карті немає жодного тега «Підлога» (на розміщенні, тайлі чи папці): ядро візьме запасне правило — папки «Ромби»/«Плита» = підлога. Постав тег «Підлога» на папку з ромбами.");
if (dupPlacements) warnings.push(`${dupPlacements} розміщень — дубль того самого тайла в тій самій точці (пропущено)`);
for (const n of warnedNoCollision) warnings.push(`тайл ${n}: не вдалося визначити форму низу — колізії не створено`);

const kindCounts = {};
for (const p of placements) { const k = auto[p.tileId]?.kind || "—"; kindCounts[k] = (kindCounts[k] || 0) + 1; }
console.log(`Автоколізій: ${autoPolys.length}; дверей: ${doors.length}`);
console.log("Види розміщень (для автоколізії):", JSON.stringify(kindCounts));
if (warnings.length) console.log(`\nПОПЕРЕДЖЕННЯ (${warnings.length}):\n` + warnings.map((w) => "  - " + w).join("\n"));
if (errors.length) {
  console.error(`\nПОМИЛКИ (${errors.length}) — карту НЕ збудовано, старі файли гри не змінено:\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

// --- 6. Запис файлів -------------------------------------------------------------------------
fs.rmSync(OUT_TILES, { recursive: true, force: true });
fs.mkdirSync(OUT_TILES, { recursive: true });
for (const [id, buf] of pngOut) fs.writeFileSync(path.join(OUT_TILES, `${id}.png`), buf);

const toPts = (poly) => poly.map(([x, y]) => ({ x, y }));
// Сервер: колізії у форматі редактора + кадри дверей (frameCollisions) + мінімальні розміщення й тайли дверей для core/movement.js makeIndex.
const frameCollisions = [];
const serverTiles = {};
for (const d of doors) {
  serverTiles[d.tileId] = { frames: tiles[d.tileId].frames };
  doorPlacements.push({ id: d.id, tileId: d.tileId, x: d.px, y: d.py, floor: d.floor, group: d.group });
  [d.closed, d.open].forEach((polys, frame) => polys.forEach((poly, i) => frameCollisions.push({ id: `fc:${d.id}:${frame}:${i}`, shape: "poly", placementId: d.id, tileId: d.tileId, frame, pts: toPts(poly) })));
}
fs.writeFileSync("data/server-map.json", JSON.stringify({
  name: raw.name, bounds, spawns, collisions, frameCollisions, placements: doorPlacements, tiles: serverTiles,
  doors: doors.map((d) => ({ id: d.id, floor: d.floor, cx: d.cx, cy: d.cy, zone: d.zone.map((poly) => toPts(poly)) })),
}));
fs.writeFileSync("public/assets/map.json", JSON.stringify({
  format: 9, name: raw.name, bounds,
  project: { gridType: grid.gridType, cellSize: grid.cellSize, floorH: FLOOR_H, tiles, tileFolders: (raw.tileFolders || []).map((f) => ({ id: f.id, name: f.name, parentId: f.parentId ?? null, ...(f.tag ? { tag: f.tag } : {}) })) },
  doors: doors.map((d) => ({ id: d.id, floor: d.floor, cx: d.cx, cy: d.cy })),
  placements,
}));
// Для режиму ?debug у клієнті (малює колізії й зони переходів поверх карти). Грі НЕ потрібен.
fs.writeFileSync("public/assets/debug-collisions.json", JSON.stringify(collisions.filter((c) => Array.isArray(c.pts)).map((c) => ({ floor: c.type === "floorTransition" ? zoneFrom(c) : c.onFloor, transition: c.type === "floorTransition", pts: c.pts.map((q) => [q.x, q.y]) }))));

console.log(`Карта "${raw.name}": ${placements.length} тайлів, ${Object.keys(tiles).length} картинок, ${solids.length} колізій (по поверхах: ${JSON.stringify(solids.reduce((a, c) => ((a[c.onFloor] = (a[c.onFloor] || 0) + 1), a), {}))}), ${transitions.length} зон переходів між поверхами, ${doors.length} дверей, ${spawns.length} спавнів`);
console.log("Межі:", bounds);
