// ============================================================================
// scripts/build-map.mjs
// Перетворює експорт TileWeaver (v6+, «рівні шарів») на файли гри:
//   data/server-map.json        — для СЕРВЕРА: межі, колізії, переходи, маска підлоги, спавни, двері (усе з РІВНЯМИ)
//   public/assets/map.json      — для КЛІЄНТА (format 12): тайли й розміщення, УЖЕ відсортовані в порядку малювання
//   public/assets/tiles/*.png   — картинки тайлів (замість base64 у json)
// Запуск:  npm run build-map -- шлях/до/tileweaver_Map.json
//
// Гра — дзеркало редактора. Геометрію тайла (якір, pivot, кадри), клас за тегом, рівень і порядок малювання рахує
// НЕ ця збірка, а дослівні копії файлів редактора: shared/sort.js і shared/game-core.js. Свої правила тут не писати.
// Порядок: рівень шару -> клас (тег) -> y якоря -> позиція шару -> номер (див. shared/sort.js).
// ============================================================================
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../shared/sort.js";       // ставить globalThis.SortRules
import "../shared/game-core.js";  // ставить globalThis.GameCore
import { decodePng, splitPng, axisFromPicture, groundPoint, bottomHalfAxes } from "./lib/png.mjs";
import { wallBands, pillarPoly } from "./lib/autocollide.mjs";
import { classifyTile } from "./lib/folder-kinds.mjs";

const G = globalThis.GameCore, S = globalThis.SortRules;

const src = process.argv[2];
if (!src) {
  console.error("Використання: npm run build-map -- <tileweaver.json>");
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(src, "utf8"));

// Старий експорт (до рівнів шарів) не підтримується: жодної міграції, файли гри не змінюються.
if (!(Number(raw.version) >= 6) || !Array.isArray(raw.layers) || !raw.layers.length) {
  console.error(`\nПОМИЛКА: експорт старий (версія ${raw.version ?? "?"}, потрібна 6+ з рівнями шарів). Перезбережи карту з нового редактора TileWeaver і експортуй ще раз.\nКарту НЕ збудовано, старі файли гри не змінено.`);
  process.exit(1);
}

const OUT_TILES = "public/assets/tiles";
fs.mkdirSync("data", { recursive: true });
// Файли пишемо ЛИШЕ в кінці й лише якщо перевірки пройшли — щоб помилка в карті не лишила гру з порожніми картинками.
const pngOut = [];

/** Читає ширину/висоту PNG з його заголовка (без бібліотек). */
function pngSize(buf) {
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/** Форма колізії редактора (poly / rect / circle) -> багатокутник [[x, y], ...]. */
function shapePts(c) {
  if (c.shape === "poly") return Array.isArray(c.pts) && c.pts.length >= 3 ? c.pts.map((q) => [q.x, q.y]) : null;
  if (c.shape === "rect") {
    const x0 = Math.min(c.x0, c.x1), x1 = Math.max(c.x0, c.x1), y0 = Math.min(c.y0, c.y1), y1 = Math.max(c.y0, c.y1);
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  }
  if (c.shape === "circle") {
    const n = 16, pts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([c.x + Math.cos(a) * c.r, c.y + Math.sin(a) * c.r]); }
    return pts;
  }
  return null;
}
const levelOfColl = (c) => (Number.isFinite(c.level) ? c.level : 0);

// --- Двері: колізії кадрів і зони беруться З РЕДАКТОРА (frameCollisions, areas), гра нічого сама не малює -------------
const DOOR_ZONE_NAME = "двері"; // назва області (areas) в редакторі, що є зоною дверей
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
/** Чи перетинаються два багатокутники (вершина всередині іншого або перетин сторін). */
function polysOverlap(a, b) {
  if (a.some(([x, y]) => pointInPoly(x, y, b)) || b.some(([x, y]) => pointInPoly(x, y, a))) return true;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  }
  return false;
}
/** Опукла оболонка точок (для запасної зони, коли в редакторі зону не намальовано). */
function convexHull(points) {
  const pts = [...new Map(points.map((q) => [q.join(","), q])).values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(pts), ...half([...pts].reverse())];
}
// Колізії кадрів дверей: placementId -> [кадр0 (закриті): [багатокутник...], кадр1 (відчинені): [...]] — вже у світових координатах.
const frameCollByPlacement = new Map();
for (const c of raw.frameCollisions || []) {
  if (!c.placementId || !Number.isInteger(c.frame) || (c.type && c.type !== "solid")) continue;
  const pts = shapePts(c);
  if (!pts) continue;
  if (!frameCollByPlacement.has(c.placementId)) frameCollByPlacement.set(c.placementId, []);
  const byFrame = frameCollByPlacement.get(c.placementId);
  (byFrame[c.frame] ||= []).push(pts);
}
const doorZones = (raw.areas || [])
  .filter((a) => String(a.name ?? "").trim().toLowerCase() === DOOR_ZONE_NAME)
  .map(shapePts).filter(Boolean);

// --- Види тайлів за папкою (map-src/folder-kinds.json) ------------------------------------
// Лише для автоколізій стін/огорожі/стовпів. На порядок малювання вид НЕ впливає.
const kindsFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../map-src/folder-kinds.json");
const cfg = JSON.parse(fs.readFileSync(kindsFile, "utf8"));
const folderById = new Map((raw.tileFolders || []).map((f) => [f.id, f]));
const errors = [], warnings = [];

const AXIS_NAME = ["невідомо", "L", "R"];

// --- Теги: клас малювання дає shared/sort.js; map-src/tags.json — лише ефект «двері» ------------
const tagsFile = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../map-src/tags.json"), "utf8"));
const tagTable = new Map(Object.entries(tagsFile.tags || {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const unknownTags = new Set();
function noteTag(v) { const k = norm(v); if (k && S.classFromTag(k) < 0 && !tagTable.has(k)) unknownTags.add(v.trim()); }
/** Ефект «двері»: тег на розміщенні, тайлі або папці (вгору по вкладених). */
function isDoorTag(p, t) {
  const list = [p.tag, t.tag];
  for (let fid = t.folderId, n = 0; fid && folderById.has(fid) && n < 50; n++) { list.push(folderById.get(fid).tag); fid = folderById.get(fid).parentId; }
  list.forEach(noteTag);
  return list.some((v) => tagTable.get(norm(v))?.door === true);
}

// --- Шари: прихований шар у грі не малюється ---------------------------------
const hiddenLayers = new Set(raw.layers.filter((l) => l.visible === false).map((l) => l.id));

// --- 1. Тайли, які реально використані на карті -----------------------------
const usedIds = new Set(raw.placements.filter((p) => !hiddenLayers.has(p.layerId)).map((p) => p.tileId));
const sizes = {};
const W = G.makeWorld(raw, sizes);   // розміри картинок дописуються в sizes нижче (той самий обʼєкт)
const tiles = {};   // для клієнта
const build = {};   // лише для збірки (вид, вісь, точка землі)
for (const id of usedIds) {
  const t = raw.tiles[id];
  if (!t || typeof t.dataURL !== "string") continue;
  const buf = Buffer.from(t.dataURL.split(",")[1], "base64");
  pngOut.push([id, buf]);
  const { w, h } = pngSize(buf);
  sizes[id] = { w, h };
  // Кадри: [sx, sw, ox, oy] — звідки брати кадр у картинці і зсув лівого верхнього кута від якоря (-ширина*pivotX, -висота*pivotY).
  // Ті самі формули, що GameCore.box / drawParams: кадри різної ширини (tile.frames) зі своїм pivot, або рівна смуга animFrames.
  let fr;
  if (Array.isArray(t.frames) && t.frames.length > 1) {
    // У кожного кадру своя прив'язка до ромба (GameCore.anchor(W, t, кадр)); якір розміщення в списку = прив'язка кадру 1,
    // тому зсув кадру i містить різницю прив'язок (як GameCore.box).
    const a0 = G.anchor(W, t);
    fr = t.frames.map((f) => { const ai = G.anchor(W, t, f); return [f.x, f.w, (ai.x - a0.x) - (f.w * f.pivotX), (ai.y - a0.y) - (h * f.pivotY)]; });
  } else {
    const n = t.animFrames > 1 ? Number(t.animFrames) : 1, sw = w / n, pv = G.tilePivot(t);
    fr = Array.from({ length: n }, (_, i) => [i * sw, sw, -(sw * pv.x), -(h * pv.y)]);
  }
  tiles[id] = {
    h, fr,
    n: t.animFrames > 1 ? Number(t.animFrames) : 1,          // кадрів для анімації (як GameCore.frameIndex)
    ms: t.animFrameMs ? Number(t.animFrameMs) : 150,
    loop: t.animLoop ? 1 : 0,
  };

  // Вид, світло/темно — з папки (лише для автоколізій).
  const info = classifyTile(t, folderById, cfg);
  const label = `${id} «${t.name ?? ""}» (${[...info.chain].reverse().join("/") || "без папки"})`;
  let kind = info.kind;
  if (!kind && t.autoShadow) kind = cfg.defaultKind || "prop"; // тайли тіней і накладок тіней папки не мають — це нормально
  if (!kind) {
    const msg = `тайл ${label} використаний на карті, але його папки немає в map-src/folder-kinds.json`;
    if (cfg.strictKinds || process.env.STRICT_KINDS === "1") errors.push(msg);
    else { kind = cfg.defaultKind || "prop"; warnings.push(`${msg} — взято вид «${kind}»`); }
  }
  const fw0 = fr[0][1];
  const png = decodePng(buf);
  // Розріз на 2 частини (sortLine): тайл малюється ДВОМА картинками-частинами однієї текстури, кожна зі своєю лінією сортування.
  // Частини — готові PNG (кожен піксель рівно в одній, як SortRules.partImage у редакторі), тож у грі нема ні маски на льоту, ні щілин між ними.
  if (S.lineActive(t) && !(Array.isArray(t.frames) && t.frames.length > 1)) {
    const fwPart = Math.floor(t.animFrames > 1 ? w / Number(t.animFrames) : w);
    let parts;
    if (!png) { parts = [buf, null]; warnings.push(`тайл ${id} «${t.name ?? ""}»: розріз на частини потребує PNG RGBA/GA 8 біт без interlace — малюється ціла картинка за лівою точкою`); }
    else parts = splitPng(png, (x, y) => S.linePartOf(t.sortLine, fwPart, h, x % fwPart, y));
    parts.forEach((pb, k) => { if (pb) { tiles[`${id}_p${k}`] = tiles[id]; pngOut.push([`${id}_p${k}`, pb]); } });
  }
  const gp = groundPoint(png, fw0) || { bx: fw0 / 2, by: h };
  const pic = axisFromPicture(png, fw0);
  const byShade = info.shade ? cfg.axisByShade[info.shade] : 0;
  const axis = pic || byShade || 0;
  if (cfg.axisKinds.includes(kind)) {
    if (pic && byShade && pic !== byShade) {
      errors.push(`тайл ${label}: картинка має вісь ${AXIS_NAME[pic]}, а папка «${info.shade === "light" ? "Світлі" : "Темні"}» вимагає ${AXIS_NAME[byShade]} — тайл у не тій папці`);
    } else if (!axis && !info.axisless) {
      warnings.push(`тайл ${label}: не вдалося визначити вісь (і це не кут) — малюватиметься як кут`);
    }
  }
  build[id] = { kind, axis, fw0, gbx: gp.bx, gby: gp.by, ha: bottomHalfAxes(png, fw0) };
}

// --- 2. Розміщення -------------------------------------------------------------
// Клієнту: [tileId, ax, ay, flags, level, cls, gf, building, door, af, tb, ays, sortY, sop] — у ПОРЯДКУ МАЛЮВАННЯ (знизу вгору).
//   ax, ay   — якір (точка прив'язки тайла на карті; ay — лінія сортування, окрім частин розрізу — див. sortY)
//   flags    — 1: flipX, 2: flipY, 4: дах, 8: тінь (shadowOf без shadowOn): тіні підряд малюються в окремий шар і не темнішають, де накладаються
//   level    — рівень шару; cls — клас з тега (SortRules.CLS)
//   gf       — поверх групи (1..15, дах = 1000) — лише для ховання верхніх поверхів, коли гравець у будинку
//   building — номер будинку (група з редактора, 1..), 0 = без групи
//   door     — номер дверей (1..), 0 = не двері
//   af       — фіксований кадр (p.animFrame), -1 = немає
//   tb       — позиція шару*1e6 + номер: розв'язує рівність (рівень, клас, y) — потрібне, коли двері міняють свою лінію сортування
//   ays      — лише двері: [лінія сортування закритих, відчинених]; інакше 0
//   sortY    — ключ сортування, коли він не збігається з якорем: частина розрізу (sortLine; tileId частини = `<id>_p0` / `<id>_p1`)
//              або накладка тіні на сусідньому обʼєкті (shadowOn: одразу після приймача, shadowY); інакше null (ay лишається якорем для малювання)
//   sop      — лише тінь (прапорець 8): прозорість тіні 0..1 (shadowCfg.opacity); тіні в шарі малюються від світлішої до темнішої, тож темніша перемагає
const seenBase = new Set(); // оригінальні розміщення, для яких вже пораховано одноразові речі (будинки, двері, автоколізії)
const missingTiles = new Map();
const seenPlacement = new Set();
let dupPlacements = 0, hiddenCount = 0;
const list = [];
for (const p of raw.placements) {
  if (hiddenLayers.has(p.layerId)) { hiddenCount++; continue; }
  if (!tiles[p.tileId]) { missingTiles.set(p.tileId, (missingTiles.get(p.tileId) || 0) + 1); continue; }
  const dupKey = [p.tileId, p.x, p.y, p.layerId, p.flipX ? 1 : 0, p.flipY ? 1 : 0, p.isRoof ? 1 : 0, p.floor ?? "", p.group ?? ""].join("|");
  if (seenPlacement.has(dupKey)) { dupPlacements++; continue; } // той самий тайл у тій самій точці двічі — зайве
  seenPlacement.add(dupKey);
  // Редактор завжди пише scaleX/scaleY; у ручних/старих файлах їх може не бути — без них GameCore.box дає NaN.
  list.push({ scaleX: 1, scaleY: 1, ...p });
}
// Єдиний порядок малювання — з редактора (GameCore.drawOrder -> SortRules). Відносний порядок list = порядок у файлі.
const ordered = G.drawOrder(W, list, null);
const listIdx = new Map(list.map((p, i) => [p, i])); // n з sort.js: номер у списку (для рівності ключів)

const placements = [];
const doors = [];      // { id, level, cx, cy, closed, open, zone }
const buildingByName = new Map(); // назва групи -> { name, floors: { поверх: [[cx, cy, hw, hh, level], ...] } }
const autoPolys = [];  // НЕ йдуть у гру: лише для звіту, що б автоколізія тримала, а ти не намалював ({ tile, level, pts })
const warnedNoCollision = new Set();
const levelsWithTiles = new Set();
const groupLevels = new Map(); // група -> { roof: [рівні], other: [рівні] }
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
const cc = cfg.collision || {};

for (const p of ordered) {
  // Частина розрізу (p.sortPart 0/1) — обгортка над розміщенням (Object.create): всі поля ті самі, але порядок і картинка свої.
  const part = p.sortPart;
  const base = part === undefined ? p : Object.getPrototypeOf(p);
  const firstTime = !seenBase.has(base);
  seenBase.add(base);
  const t = raw.tiles[p.tileId], b = build[p.tileId];
  if ((p.scaleX ?? 1) !== 1 || (p.scaleY ?? 1) !== 1 || p.rotation || p.skewX) {
    warnings.push(`розміщення ${p.id}: масштаб/поворот/нахил — гра їх не малює`);
  }
  const a = G.anchor(W, t);
  const ax = p.x + a.x, ay = p.y + a.y;
  const level = G.levelOf(W, p), cls = G.placementClass(W, p), gf = G.floorOf(p);
  levelsWithTiles.add(level);
  const box = G.box(W, p, 0); // рамка кадру 1 (як «офіційна» рамка редактора)
  const isGround = G.isGround(W, p) && !p.isRoof;

  if (p.group && firstTime) {
    if (!buildingByName.has(p.group)) buildingByName.set(p.group, { name: p.group, floors: {} });
    const gl = groupLevels.get(p.group) || { roof: [], other: [] };
    (p.isRoof ? gl.roof : gl.other).push(level); groupLevels.set(p.group, gl);
    // «Я в будинку»: ромб підлоги групи — як GameCore.insideGroups (центр, піввисота 16.5, запас 8/4 дає клієнт).
    if (isGround) {
      const cx = (box.x0 + box.x1) / 2, cy = box.y0 + 16.5, hw = (box.x1 - box.x0) / 2;
      (buildingByName.get(p.group).floors[gf] ||= []).push([cx, cy, hw, 16.5, level]);
    }
  }
  const bIdx = p.group ? [...buildingByName.keys()].indexOf(p.group) + 1 : 0;

  // Двері (тег «двері» з map-src/tags.json): тайл з 2 кадрами (1 — закриті, 2 — відчинені). Колізії кадрів — з редактора.
  let doorIdx = 0;
  if (firstTime && isDoorTag(p, t) && !p.isRoof) {
    const label = `${p.id ?? p.tileId} (тайл ${p.tileId} «${t.name ?? ""}»)`;
    const byFrame = (p.id && frameCollByPlacement.get(p.id)) || [];
    if (tiles[p.tileId].fr.length !== 2) warnings.push(`двері ${label}: потрібен тайл рівно з 2 кадрами (1 — закриті, 2 — відчинені); гра ці двері пропускає`);
    else if (!p.id) warnings.push(`двері ${label}: у розміщення нема id — стан дверей не вдасться зберегти; пропущено`);
    else if (!byFrame[0]?.length || !byFrame[1]?.length) warnings.push(`двері ${label}: у редакторі нема колізії для ${!byFrame[0]?.length ? "кадру 1 (закриті)" : "кадру 2 (відчинені)"} — двері пропущено`);
    else {
      const [cx, cy] = polyCenter(byFrame[0].flat());
      doors.push({ id: p.id, level, cx: Math.round(cx * 10) / 10, cy: Math.round(cy * 10) / 10, closed: byFrame[0], open: byFrame[1], zone: [] });
      doorIdx = doors.length;
    }
  }

  // Автоколізія з виду тайла (стіни/огорожа — смуга за лінією основи, кути — з форми низу; стовпи — коло). Рівень = рівень шару.
  if (firstTime && !p.isRoof && (b.kind === "wall" || b.kind === "fence" || b.kind === "pillar")) {
    const x0 = Math.round(box.x0), y0 = Math.round(box.y0);
    const pvx = x0 + b.fw0 * box.pv.x;
    let gx = x0 + b.gbx;
    const gy = y0 + b.gby;
    if (p.flipX) gx = 2 * pvx - gx; // віддзеркалення навколо pivot, як при малюванні
    if (b.kind === "pillar") {
      autoPolys.push({ tile: t.name ?? p.tileId, level, pts: pillarPoly(gx, gy, (cc.pillar || { radius: 5 }).radius) });
    } else {
      if (!b.axis && !b.ha[0] && !b.ha[1]) warnedNoCollision.add(`${p.tileId} «${t.name ?? ""}»`);
      const halves = b.axis ? [b.axis, b.axis] : b.ha;
      wallBands(gx, gy, b.fw0, halves, !!p.flipX, (cc[b.kind] || { thickness: 8 }).thickness).forEach((pts, i) =>
        autoPolys.push({ tile: t.name ?? p.tileId, level, pts }));
    }
  }

  const isShadow = p.shadowOf !== undefined && p.shadowOn === undefined; // накладки shadowOn малюються як звичайні розміщення
  const flags = (p.flipX ? 1 : 0) | (p.flipY ? 2 : 0) | (p.isRoof ? 4 : 0) | (isShadow ? 8 : 0);
  const sop = isShadow ? Math.round(Math.max(0, Math.min(1, Number(p.shadowCfg?.opacity) || 0)) * 1000) / 1000 : 0;
  const af = p.animFrame != null && Number.isFinite(Number(p.animFrame)) ? Number(p.animFrame) | 0 : -1;
  // tb — рівність ключів сортування (позиція шару, потім номер): те саме, що li/n у shared/sort.js, в одному числі.
  // ays — лише двері: лінія сортування КОЖНОГО кадру (у кожного кадру своя прив'язка; редактор сортує за показаним кадром).
  const tb = (W.layers[p.layerId]?.li ?? 0) * 1e6 + listIdx.get(base);
  const ays = doorIdx ? [0, 1].map((i) => p.y + G.anchor(W, t, t.frames[i]).y) : 0;
  // Частина розрізу: своя картинка (`<id>_p<k>`) і свій фіксований ключ сортування (висота лівої/правої точки, як GameCore.drawOrder). Порожню частину не малюємо.
  const partId = part === undefined ? p.tileId : `${p.tileId}_p${part}`;
  if (!tiles[partId]) continue;
  const sortY = part !== undefined ? Math.round(S.linePartYs(t.sortLine, G.lineWorld(W, base))[part] * 1000) / 1000
    : (p.shadowOn !== undefined && Number.isFinite(p.shadowY) ? Math.round(p.shadowY * 1000) / 1000 : null);
  placements.push(isShadow ? [partId, ax, ay, flags, level, cls, gf, bIdx, doorIdx, af, tb, ays, sortY, sop] : [partId, ax, ay, flags, level, cls, gf, bIdx, doorIdx, af, tb, ays, sortY]);
  minX = Math.min(minX, box.x0); minY = Math.min(minY, box.y0);
  maxX = Math.max(maxX, box.x1); maxY = Math.max(maxY, box.y1);
}

// Зони дверей: область «двері» з редактора, що перетинає колізію дверей (будь-якого кадру), належить цим дверям.
// Немає такої області — запасна зона: опукла оболонка колізій обох кадрів плюс запас на розмір ніг.
const zonePad = ((cfg.collision || {}).door || {}).zonePad || [6, 3];
for (const d of doors) {
  const own = [...d.closed, ...d.open];
  d.zone = doorZones.filter((z) => own.some((dp) => polysOverlap(z, dp)));
  if (!d.zone.length) {
    const pts = own.flat().flatMap(([x, y]) => [[x - zonePad[0], y - zonePad[1]], [x + zonePad[0], y - zonePad[1]], [x + zonePad[0], y + zonePad[1]], [x - zonePad[0], y + zonePad[1]]]);
    d.zone = [convexHull(pts)];
    warnings.push(`двері ${d.id}: у редакторі нема області «${DOOR_ZONE_NAME}», що перетинає колізію дверей — зону побудовано автоматично`);
  }
}

// --- 3. Межі світу: за розміщеними тайлами + відступ ------------------------
const PAD = 16;
const bounds = placements.length
  ? { minX: Math.round(minX) + PAD, minY: Math.round(minY) + PAD, maxX: Math.round(maxX) - PAD, maxY: Math.round(maxY) - PAD }
  : { minX: 0, minY: 0, maxX: 0, maxY: 0 };

// --- 4. Колізії, переходи, спавни для сервера ---------------------------------
// Колізія діє на своєму РІВНІ (c.level, типово 0). Форми rect/circle переводяться в багатокутник.
const collisions = [];
for (const c of raw.collisions || []) {
  if ((c.type || "solid") !== "solid") continue;
  const pts = shapePts(c);
  if (pts) collisions.push({ id: c.id, level: levelOfColl(c), pts });
}
// Автоколізій НЕМАЄ: гра колізить лише тим, що намальовано в редакторі (як «Перегляд»): ручні solid-колізії + колізії кадрів дверей + зони переходів.
{ // однакові багатокутники — зайве: лишаємо перший
  const seen = new Set(); let dup = 0;
  for (let i = collisions.length - 1; i >= 0; i--) {
    const k = collisions[i].level + JSON.stringify(collisions[i].pts.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)]));
    if (seen.has(k)) { collisions.splice(i, 1); dup++; } else seen.add(k);
  }
  if (dup) console.log(`Прибрано однакових колізій: ${dup}`);
}
// Переходи між рівнями — як у редакторі: зона floorTransition (level -> toLevel); гравець рівня зони заходить у неї — рівень стає toLevel. Без пар. Правило — на сервері (Movement.updateLevel).
const transitions = [];
for (const c of raw.collisions || []) {
  if (c.type === "trigger" && Number.isFinite(c.floor)) { warnings.push(`колізія ${c.id}: тригер з полем floor як перехід більше не підтримується — зроби зону floorTransition`); continue; }
  if (c.type !== "floorTransition") continue;
  if (!Number.isFinite(c.toLevel)) { warnings.push(`перехід ${c.id}: нема toLevel — пропущено`); continue; }
  const pts = shapePts(c);
  if (pts) transitions.push({ id: c.id, level: levelOfColl(c), toLevel: c.toLevel, pts });
}
// Спавн: рівень з точки (якщо редактор його дасть), інакше 1 — рівень, по якому ходять.
const SPAWN_LEVEL = 1;
const spawns = (raw.spawns || []).map((s) => ({ x: s.x, y: s.y, level: Number.isFinite(s.level) ? s.level : SPAWN_LEVEL }));

// --- 5. Перевірки карти ----------------------------------------------------------------------
if (missingTiles.size) warnings.push(`${[...missingTiles.values()].reduce((a, b) => a + b, 0)} розміщень посилаються на тайли, яких немає у файлі карти (${[...missingTiles.keys()].join(", ")}) — вони НЕ потрапили в гру. Експорт редактора не віддав для них картинок.`);
if (hiddenCount) warnings.push(`${hiddenCount} розміщень з прихованих шарів (visible: false) — у гру не потрапили`);
if (unknownTags.size) warnings.push(`теги, яких не знає ні shared/sort.js, ні map-src/tags.json (ігноруються): ${[...unknownTags].join(", ")}`);
if (dupPlacements) warnings.push(`${dupPlacements} розміщень — дубль того самого тайла в тій самій точці (пропущено)`);
for (const [g, gl] of groupLevels) {
  if (gl.roof.length && gl.other.length && Math.min(...gl.roof) <= Math.max(...gl.other)) {
    warnings.push(`будинок «${g}»: дах на рівні ${Math.min(...gl.roof)}, а не-дах має рівень ${Math.max(...gl.other)} — дах не вищий за решту будинку`);
  }
}
const noTiles = (lv) => !levelsWithTiles.has(lv);
const collLevels = [...new Set(collisions.map((c) => c.level))].filter(noTiles);
if (collLevels.length) warnings.push(`колізії на рівнях без жодного тайла: ${collLevels.join(", ")}`);
for (const d of doors) if (noTiles(d.level)) warnings.push(`двері ${d.id} на рівні ${d.level}, де нема тайлів`);
for (const tr of transitions) {
  if (tr.toLevel === tr.level) warnings.push(`перехід ${tr.id}: веде на той самий рівень (${tr.level}) — нічого не робить`);
}
if (!spawns.length) warnings.push(`у карті нема точок спавну — гравець з'явиться біля центру світу на рівні ${SPAWN_LEVEL}`);

const levelsUsed = [...levelsWithTiles].sort((a, b) => a - b);
console.log(`Рівні з тайлами: ${levelsUsed.join(", ") || "—"}`);
{ // Звіт: де стіна/огорожа/стовп МАЛИ Б колізію (за видом папки), а ручної колізії поруч нема — це місця, які тепер прохідні
  const pip = (x, y, pts) => { let r = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r; } return r; };
  const dseg = (x, y, [ax, ay], [bx, by]) => { const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)); return Math.hypot(x - (ax + t * dx), y - (ay + t * dy)); };
  const near = (x, y, c) => pip(x, y, c.pts) || c.pts.some((q, i) => dseg(x, y, q, c.pts[(i + 1) % c.pts.length]) <= 12);
  const open = autoPolys.filter((a) => {
    const cx = a.pts.reduce((s, q) => s + q[0], 0) / a.pts.length, cy = a.pts.reduce((s, q) => s + q[1], 0) / a.pts.length;
    return !collisions.some((c) => c.level === a.level && near(cx, cy, c));
  });
  const byLvl = {};
  for (const a of open) (byLvl[a.level] ||= []).push(`${a.tile}: ${Math.round(a.pts.reduce((s, q) => s + q[0], 0) / a.pts.length)}, ${Math.round(a.pts.reduce((s, q) => s + q[1], 0) / a.pts.length)}`);
  fs.writeFileSync("map-uncovered.txt", `Місця, де стіна/огорожа/стовп (за видом папки) МАЛИ БИ колізію, а твоєї ручної колізії на цьому рівні поруч (до 12 px) нема.\nТепер гра колізить лише намальованим — тут можна пройти крізь.\nФормат: рівень -> тайл: x, y центру\n\n` + Object.entries(byLvl).map(([l, a]) => `== рівень ${l} (${a.length}) ==\n` + a.join("\n")).join("\n\n") + "\n");
  console.log(`Автоколізій НЕМАЄ (гра колізить лише намальованим). Колізій у грі: ${collisions.length}; дверей: ${doors.length}; без ручної колізії поруч: ${open.length} місць (див. map-uncovered.txt)`);
}
if (warnings.length) console.log(`\nПОПЕРЕДЖЕННЯ (${warnings.length}):\n` + warnings.map((w) => "  - " + w).join("\n"));
if (errors.length) {
  console.error(`\nПОМИЛКИ (${errors.length}) — карту НЕ збудовано, старі файли гри не змінено:\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

// --- 6. Запис файлів -------------------------------------------------------------------------
fs.rmSync(OUT_TILES, { recursive: true, force: true });
fs.mkdirSync(OUT_TILES, { recursive: true });
for (const [id, buf] of pngOut) fs.writeFileSync(path.join(OUT_TILES, `${id}.png`), buf);
fs.writeFileSync("data/server-map.json", JSON.stringify({ name: raw.name, bounds, collisions, transitions, spawns, doors }));
fs.writeFileSync("public/assets/map.json", JSON.stringify({
  // v — хеш карти: адреси тайлів /assets/tiles/<id>.png?v=<хеш> кешуються назавжди
  format: 12, v: crypto.createHash("sha1").update(fs.readFileSync(src)).digest("hex").slice(0, 10), name: raw.name, bounds, tiles,
  buildings: [...buildingByName.values()],
  doors: doors.map((d) => ({ id: d.id, level: d.level, cx: d.cx, cy: d.cy })),
  placements,
}));
// Для режиму ?debug у клієнті (малює колізії поверх карти). Грі НЕ потрібен.
fs.writeFileSync("public/assets/debug-collisions.json", JSON.stringify(collisions.map((c) => c.pts)));

console.log(`Карта "${raw.name}": ${placements.length} тайлів, ${Object.keys(tiles).length} картинок, ${collisions.length} колізій (по рівнях: ${JSON.stringify(collisions.reduce((a, c) => ((a[c.level] = (a[c.level] || 0) + 1), a), {}))}), ${transitions.length} зон переходу, ${spawns.length} спавнів`);
console.log("Межі:", bounds);
