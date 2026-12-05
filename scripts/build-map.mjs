// ============================================================================
// scripts/build-map.mjs
// Перетворює експорт TileWeaver (.json) на два файли:
//   data/server-map.json        — для СЕРВЕРА: межі, колізії, спавни (кілька КБ)
//   public/assets/map.json      — для КЛІЄНТА: що і де малювати (format 7: шари -> групи, будинки за групою з редактора)
//   public/assets/tiles/*.png   — картинки тайлів (замість base64 у json)
// Запуск:  npm run build-map -- шлях/до/tileweaver_Map.json
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, axisFromPicture, groundPoint, bottomHalfAxes } from "./lib/png.mjs";
import { wallBands, pillarPoly } from "./lib/autocollide.mjs";
import { classifyTile } from "./lib/folder-kinds.mjs";

const src = process.argv[2];
if (!src) {
  console.error("Використання: npm run build-map -- <tileweaver.json>");
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(src, "utf8"));

const OUT_TILES = "public/assets/tiles";
fs.mkdirSync("data", { recursive: true });
// Файли пишемо ЛИШЕ в кінці й лише якщо перевірки пройшли — щоб помилка в карті не лишила гру з порожніми картинками.
const pngOut = [];

/** Читає ширину/висоту PNG з його заголовка (без бібліотек). */
function pngSize(buf) {
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

// --- Правила позиціювання ПЕРЕНЕСЕНІ З РЕДАКТОРА (index.html, placementBBox) ---------------
// Якір тайла = (p.x, p.y) + зсув gridAnchor/edgeAnchorT (точка на ребрі ромба клітинки).
// Лівий верхній кут = якір - розмір * pivot. Pivot за замовчуванням — ЦЕНТР (0.5, 0.5).
const CELL = raw.cellSize || 64;
function diamondVertices() {
  if (raw.gridType === "isoAsym") {
    const k = CELL / 64;
    return [{ x: 0, y: -16 * k }, { x: 30 * k, y: -1 * k }, { x: -2 * k, y: 15 * k }, { x: -32 * k, y: 0 }];
  }
  if (raw.gridType === "iso" || raw.gridType === "isoPixel") {
    const hw = CELL / 2, hh = CELL / 4;
    return [{ x: 0, y: -hh }, { x: hw, y: 0 }, { x: 0, y: hh }, { x: -hw, y: 0 }];
  }
  return [{ x: 0, y: -CELL / 2 }, { x: CELL / 2, y: 0 }, { x: 0, y: CELL / 2 }, { x: -CELL / 2, y: 0 }];
}
function pointOnDiamond(t) {
  const v = diamondVertices();
  t = ((t % 1) + 1) % 1;
  const seg = t * 4, i0 = Math.floor(seg) % 4, i1 = (i0 + 1) % 4, f = seg - Math.floor(seg);
  const a = v[i0], b = v[i1];
  return { x: Math.round(a.x + (b.x - a.x) * f), y: Math.round(a.y + (b.y - a.y) * f) };
}
function gridAnchorOffset(t) {
  if (typeof t.edgeAnchorT === "number") return pointOnDiamond(t.edgeAnchorT);
  const names = { top: 0, right: 1, bottom: 2, left: 3 };
  if (t.gridAnchor && t.gridAnchor in names) {
    const v = diamondVertices()[names[t.gridAnchor]];
    return { x: Math.round(v.x), y: Math.round(v.y) };
  }
  return { x: 0, y: 0 };
}
function tilePivot(t) {
  if (t.pivotX != null && t.pivotY != null) return { x: t.pivotX, y: t.pivotY };
  if (t.anchor === "bottom") return { x: 0.5, y: 1 };
  return { x: 0.5, y: 0.5 };
}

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
  if (c.shape !== "poly" || !c.placementId || !Number.isInteger(c.frame) || !Array.isArray(c.pts) || c.pts.length < 3) continue;
  if (!frameCollByPlacement.has(c.placementId)) frameCollByPlacement.set(c.placementId, []);
  const byFrame = frameCollByPlacement.get(c.placementId);
  (byFrame[c.frame] ||= []).push(c.pts.map((q) => [q.x, q.y]));
}
const doorZones = (raw.areas || [])
  .filter((a) => a.shape === "poly" && Array.isArray(a.pts) && a.pts.length >= 3 && String(a.name ?? "").trim().toLowerCase() === DOOR_ZONE_NAME)
  .map((a) => a.pts.map((q) => [q.x, q.y]));

// --- Види тайлів за папкою (map-src/folder-kinds.json) ------------------------------------
// Єдина таблиця "папка -> вид" для всіх будинків. Лежить у репозиторії, а не поряд з картою.
const kindsFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../map-src/folder-kinds.json");
const cfg = JSON.parse(fs.readFileSync(kindsFile, "utf8"));
const folderById = new Map((raw.tileFolders || []).map((f) => [f.id, f]));
const errors = [], warnings = [];

const AXIS_NAME = ["невідомо", "L", "R"];

// --- 1. Тайли, які реально використані на карті -----------------------------
const usedIds = new Set(raw.placements.map((p) => p.tileId));
const tiles = {};
const doors = []; // двері: { id, floor, cx, cy, closed: [багатокутники], open: [...], zone: [...] }
for (const id of usedIds) {
  const t = raw.tiles[id];
  if (!t) continue;
  const buf = Buffer.from(t.dataURL.split(",")[1], "base64");
  pngOut.push([id, buf]);
  const { w, h } = pngSize(buf);
  let pv = tilePivot(t);
  const ga = gridAnchorOffset(t);
  const frames = t.animFrames ? Number(t.animFrames) : 1;
  // Кожен кадр має СВОЮ точку прив'язки (t.frames[i].pivotX/pivotY): кадр стоїть так, щоб його pivot лежав на якорі розміщення.
  // Кадр 1 задає pivot тайла (px, py), решта — зсув відносно кадру 1 (fo), щоб клієнт малював кожен кадр на його місці.
  const fw0 = w / frames;
  let frameOffsets = null;
  if (Array.isArray(t.frames) && t.frames.length) {
    if (t.frames.length !== frames || t.frames.some((fr, i) => fr.w !== fw0 || fr.x !== i * fw0)) {
      warnings.push(`тайл ${id} має кадри різної ширини чи не по порядку (tile.frames) — pivot кадрів не застосовано`);
    } else {
      const pvs = t.frames.map((fr) => ({ x: Number.isFinite(fr.pivotX) ? fr.pivotX : pv.x, y: Number.isFinite(fr.pivotY) ? fr.pivotY : pv.y }));
      pv = pvs[0];
      const off = pvs.map((q) => [Math.round(-fw0 * q.x) - Math.round(-fw0 * pvs[0].x), Math.round(-h * q.y) - Math.round(-h * pvs[0].y)]);
      if (off.some(([dx, dy]) => dx || dy)) frameOffsets = off;
    }
  }

  // Вид, "внутрішня" позначка, світло/темно — з папки.
  const info = classifyTile(t, folderById, cfg);
  const label = `${id} «${t.name ?? ""}» (${[...info.chain].reverse().join("/") || "без папки"})`;
  // Папки немає в таблиці: збірку НЕ зупиняємо — тайл отримує вид cfg.defaultKind (за замовчуванням prop) + попередження.
  // Суворий режим (cfg.strictKinds = true у folder-kinds.json або STRICT_KINDS=1) повертає зупинку з помилкою.
  let kind = info.kind;
  if (!kind) {
    const msg = `тайл ${label} використаний на карті, але його папки немає в map-src/folder-kinds.json`;
    if (cfg.strictKinds || process.env.STRICT_KINDS === "1") errors.push(msg);
    else { kind = cfg.defaultKind || "prop"; warnings.push(`${msg} — взято вид «${kind}»`); }
  }

  // Напрям: ЗА КАРТИНКОЮ (основне) і за папкою Світлі/Темні (друге джерело).
  const png = decodePng(buf);
  const gp = groundPoint(png, w / frames) || { bx: w / frames / 2, by: h };
  const pic = axisFromPicture(png, w / frames);
  const byShade = info.shade ? cfg.axisByShade[info.shade] : 0;
  let axis = pic || byShade || 0;
  if (cfg.axisKinds.includes(kind)) {
    if (pic && byShade && pic !== byShade) {
      errors.push(`тайл ${label}: картинка має вісь ${AXIS_NAME[pic]}, а папка «${info.shade === "light" ? "Світлі" : "Темні"}» вимагає ${AXIS_NAME[byShade]} — тайл у не тій папці`);
    } else if (!axis && !info.axisless) {
      warnings.push(`тайл ${label}: не вдалося визначити вісь (і це не кут) — малюватиметься як кут`);
    }
  }
  // Заготовка під крок 2: ЄДИНА поведінка за видом. Поки клієнт розуміє лише старий міст (rule/tag).
  tiles[id] = {
    w, h, px: pv.x, py: pv.y, gx: ga.x, gy: ga.y,
    // анімація — горизонтальна стрічка кадрів; як у редакторі, крутиться лише з галочкою "Грати постійно"
    gbx: gp.bx, gby: gp.by,
    ha: bottomHalfAxes(png, w / frames),
    frames,
    ...(frameOffsets ? { fo: frameOffsets } : {}),
    frameMs: t.animFrameMs ? Number(t.animFrameMs) : 150,
    loop: t.animLoop ? 1 : 0,
    kind,
    shade: info.shade,
    axis,
  };
}

// --- 2. Розміщення: одразу рахуємо ТОЧНО ТАК, як редактор ---------------------
// [tileId, x0, y0, z, sortKey, flags, gx, gy, pvx, pvy, axis, ax, sy, group, building, door]
//   ax, sy    — точка опори (ребро ромба з редактора) і ключ глибини; group — індекс у groups (поверх або дах)
//   axis      — напрям стіни ПІСЛЯ віддзеркалення: 1 = L (знизу-ліворуч угору-праворуч), 2 = R, 0 = невідомо
//   x0,y0     — лівий верхній кут (цілі, як Math.round у редакторі)
//   sortKey   — p.sortY ?? p.y (редактор сортує за (z, sortKey))
//   flags     — 1: flipX, 2: flipY, 4: isRoof, біти 3..6: поверх тайла, 128: тег draw "under" (завжди під персонажем), 256: тег draw "over" (завжди над)
//   building  — номер будинку (група з редактора, 1..), 0 = без групи
//   door      — номер дверей у списку doors (1..), 0 = не двері
//   ax,sy     — точка прив'язки (pivot з редактора; може лежати за межами картинки) — за нею рахується глибина
//   pvx,pvy   — точка, навколо якої віддзеркалюється
const placements = [];
const warnedNoCollision = new Set();
// Групи малювання — за ПОВЕРХОМ і ДАХОМ розміщення з редактора (p.floor / p.isRoof). Без поверху (трава, декор) — поверх 1.
// Порядок: поверхи за зростанням, дах останнім. Шари редактора на порядок малювання не впливають.
const floorOfPlacement = (p) => (Number.isFinite(p.floor) && p.floor >= 1 ? Math.min(15, Math.floor(p.floor)) : 1);
const groupKey = (p) => (p.isRoof ? "roof" : "floor" + floorOfPlacement(p));
const groupDefs = new Map(); // key -> { floor, roof }
for (const p of raw.placements) groupDefs.set(groupKey(p), p.isRoof ? { floor: 0, roof: 1 } : { floor: floorOfPlacement(p), roof: 0 });
groupDefs.set("floor1", { floor: 1, roof: 0 });
groupDefs.set("roof", groupDefs.get("roof") || { floor: 0, roof: 1 });
const groups = [...groupDefs.entries()].sort((a, b) => a[1].roof - b[1].roof || a[1].floor - b[1].floor);
const groupIndex = new Map(groups.map(([k], i) => [k, i]));

// --- Теги (map-src/tags.json): тег на розміщенні, на тайлі або на папці тайла (в т.ч. батьківській) -> ефект ---
const tagsFile = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../map-src/tags.json"), "utf8"));
const tagTable = new Map(Object.entries(tagsFile.tags || {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
const unknownTags = new Set(), conflictTiles = new Set();
function effectsOf(tagValues) { // повертає { draw: null|"under"|"over", floor: bool, door: bool }
  const e = { draw: null, floor: false, door: false };
  for (const v of tagValues) {
    if (typeof v !== "string" || !v.trim()) continue;
    const eff = tagTable.get(v.trim().toLowerCase());
    if (!eff) { unknownTags.add(v.trim()); continue; }
    if (eff.draw) { if (e.draw && e.draw !== eff.draw) e.conflict = true; e.draw = eff.draw; }
    if (eff.floor) e.floor = true;
    if (eff.door) e.door = true;
  }
  return e;
}
const tagsOfTile = new Map(); // tileId -> [теги тайла і всіх його папок]
for (const id of usedIds) {
  const t = raw.tiles[id]; if (!t) continue;
  const list = [t.tag]; let fid = t.folderId;
  for (let n = 0; fid && folderById.has(fid) && n < 50; n++) { list.push(folderById.get(fid).tag); fid = folderById.get(fid).parentId; }
  tagsOfTile.set(id, list);
}
let anyFloorEffect = false;
// Підлога поверхів 2+ (плоскі тайли: плита, паркет): гравець на цьому поверсі може стояти лише на них (+ сходи).
// Ромб верхньої грані тайла: центр (x0 + w/2, y0 + 16.5), півширини w/2, піввисота 16.5.
const floorMask = [];
// Будинки: назва групи з редактора (поле group у розміщення) -> { name, floors: { N: [[cx, cy, hw, hh], ...] } }.
// Ромби підлоги будинку (кожного поверху) — це і є «я в будинку»: ноги стоять на такому ромбі. Трава без групи сюди не потрапляє.
const buildingByName = new Map();
const missingTiles = new Map(); // tileId -> скільки розміщень без картинки пропущено
const seenPlacement = new Set();
let dupPlacements = 0;
const autoPolys = []; // автоколізія: { id, floor, pts }
let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
for (const p of raw.placements) {
  const t = tiles[p.tileId];
  if (!t) { missingTiles.set(p.tileId, (missingTiles.get(p.tileId) || 0) + 1); continue; }
  const dupKey = [p.tileId, p.x, p.y, p.z, p.layerId, p.flipX ? 1 : 0, p.flipY ? 1 : 0, p.isRoof ? 1 : 0].join("|");
  if (seenPlacement.has(dupKey)) { dupPlacements++; continue; } // той самий тайл у тій самій точці двічі — зайве
  seenPlacement.add(dupKey);
  if ((p.scaleX ?? 1) !== 1 || (p.scaleY ?? 1) !== 1 || p.rotation || p.skewX) {
    console.warn(`УВАГА: ${p.id} має масштаб/поворот/нахил — гра це не підтримує`);
  }
  const fw = t.w / t.frames;
  const ax = p.x + t.gx, ay = p.y + t.gy;
  const x0 = Math.round(ax - fw * t.px), y0 = Math.round(ay - t.h * t.py);
  const tFloor = Number.isFinite(p.floor) && p.floor >= 1 ? Math.min(15, Math.floor(p.floor)) : 0;
  // Теги -> ефекти (див. map-src/tags.json): під гравцем / над гравцем / підлога.
  const eff = effectsOf([...(tagsOfTile.get(p.tileId) || []), p.tag]);
  if (eff.conflict) conflictTiles.add(`${p.tileId} «${t.name ?? ""}»`);
  const isGround = eff.floor && !p.isRoof; // підлога поверху (тайл з позначкою «дах» — це дах)
  if (isGround) anyFloorEffect = true;
  const flags = (p.flipX ? 1 : 0) | (p.flipY ? 2 : 0) | (p.isRoof ? 4 : 0) | (tFloor << 3) | (eff.draw === "under" ? 128 : 0) | (eff.draw === "over" ? 256 : 0);
  if (tFloor >= 2 && isGround) floorMask.push([tFloor, x0 + fw / 2, y0 + 16.5, fw / 2, 16.5]);
  const pvx = x0 + fw * t.px, pvy = y0 + t.h * t.py;
  let gx = x0 + t.gbx;
  const gy = y0 + t.gby;
  if (p.flipX) gx = 2 * pvx - gx; // віддзеркалення навколо pivot, як при малюванні
  // Автоколізія з виду тайла (стіни/огорожа — смуга за лінією основи, кути — з форми низу; стовпи — коло).
  const lvl = Math.max(1, tFloor);
  const cc = cfg.collision || {};
  // Двері (тег «Двері»): тайл з 2 кадрами (1 — закриті, 2 — відчинені). Колізії кадрів дає редактор (frameCollisions), стан — сервер.
  let doorIdx = 0;
  if (eff.door && !p.isRoof) {
    const label = `${p.id ?? p.tileId} (тайл ${p.tileId} «${t.name ?? ""}»)`;
    const byFrame = (p.id && frameCollByPlacement.get(p.id)) || [];
    if (t.frames !== 2) warnings.push(`двері ${label}: потрібен тайл рівно з 2 кадрами (1 — закриті, 2 — відчинені); гра ці двері пропускає`);
    else if (!p.id) warnings.push(`двері ${label}: у розміщення нема id — стан дверей не вдасться зберегти; пропущено`);
    else if (!byFrame[0]?.length || !byFrame[1]?.length) warnings.push(`двері ${label}: у редакторі нема колізії для ${!byFrame[0]?.length ? "кадру 1 (закриті)" : "кадру 2 (відчинені)"} — двері пропущено`);
    else {
      const [cx, cy] = polyCenter(byFrame[0].flat());
      doors.push({ id: p.id, floor: lvl, cx: Math.round(cx * 10) / 10, cy: Math.round(cy * 10) / 10, closed: byFrame[0], open: byFrame[1], zone: [] });
      doorIdx = doors.length;
    }
  }
  if ((t.kind === "wall" || t.kind === "fence") && !p.isRoof) {
    if (!t.axis && !t.ha[0] && !t.ha[1]) warnedNoCollision.add(`${p.tileId} «${tiles[p.tileId]?.name ?? ""}»`);
    // Пряма стіна (вісь за картинкою відома) — суцільна смуга; кут (вісь 0) — дві смуги за формою низу.
    const halves = t.axis ? [t.axis, t.axis] : t.ha;
    wallBands(gx, gy, fw, halves, !!p.flipX, (cc[t.kind] || { thickness: 8 }).thickness).forEach((pts, i) =>
      autoPolys.push({ id: `auto:${p.id ?? p.tileId}:${i}`, floor: lvl, pts }));
  } else if (t.kind === "pillar") {
    autoPolys.push({ id: `auto:${p.id ?? p.tileId}`, floor: lvl, pts: pillarPoly(gx, gy, (cc.pillar || { radius: 5 }).radius) });
  }
  // Група малювання: поверх або дах розміщення (див. вище).
  const grp = groupIndex.get(groupKey(p));
  let bIdx = 0;
  if (p.group) {
    if (!buildingByName.has(p.group)) buildingByName.set(p.group, { name: p.group, floors: {} });
    bIdx = [...buildingByName.keys()].indexOf(p.group) + 1;
    const gdef = groups[grp][1];
    if (isGround && !gdef.roof && gdef.floor >= 1) (buildingByName.get(p.group).floors[gdef.floor] ||= []).push([x0 + fw / 2, y0 + 16.5, fw / 2, 16.5]);
  }
  // Точка опори для сортування — точка на ребрі ромба клітинки з редактора (ax, ay), а не «земля за пікселями».
  // sy: за чим сортуємо за глибиною (тіні мають sortY — «трохи глибше за власника»).
  const sy = p.sortY != null ? p.sortY + t.gy : ay;
  placements.push([p.tileId, x0, y0, p.z, p.sortY != null ? p.sortY : p.y, flags, gx, gy, pvx, pvy, (p.flipX ? 1 : 0) !== (p.flipY ? 1 : 0) ? [0, 2, 1][t.axis] : t.axis, ax, sy, grp, bIdx, doorIdx]);
  minX = Math.min(minX, x0); minY = Math.min(minY, y0);
  maxX = Math.max(maxX, x0 + fw); maxY = Math.max(maxY, y0 + t.h);
}

// Рамка дверей без власного нахилу (вузька смужка): вісь береться з найближчої балки чи дверей поруч.
for (const pl of placements) {
  if (tiles[pl[0]].kind !== "door_frame" || pl[10]) continue;
  let best = null, bestD = 80;
  for (const o of placements) {
    if (!o[10] || !["beam", "door"].includes(tiles[o[0]].kind)) continue;
    const d = Math.hypot(o[6] - pl[6], o[7] - pl[7]);
    if (d < bestD) { bestD = d; best = o; }
  }
  if (best) pl[10] = best[10];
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
const bounds = { minX: minX + PAD, minY: minY + PAD, maxX: maxX - PAD, maxY: maxY - PAD };

// --- 4. Колізії і спавни для сервера ----------------------------------------
// Поверх колізії: onFloor (1, 2, 3...); немає поля = поверх 1.
const floorOf = (c) => (Number.isFinite(c.onFloor) && c.onFloor >= 1 ? Math.floor(c.onFloor) : 1);
const collisions = raw.collisions
  .filter((c) => c.shape === "poly" && c.type === "solid")
  .map((c) => ({ id: c.id, floor: floorOf(c), pts: c.pts.map((q) => [q.x, q.y]) }));
collisions.push(...autoPolys);
{ // однакові багатокутники (ручні й авто) — зайве: лишаємо перший
  const seen = new Set(); let dup = 0;
  for (let i = collisions.length - 1; i >= 0; i--) {
    const k = collisions[i].floor + JSON.stringify(collisions[i].pts.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)]));
    if (seen.has(k)) { collisions.splice(i, 1); dup++; } else seen.add(k);
  }
  if (dup) console.log(`Прибрано однакових колізій: ${dup}`);
}
// Зони зміни поверху. Два способи позначити в редакторі, гра розуміє обидва:
//   floorTransition: onFloor (де діє) + toFloor (куди переносить; fromFloor = onFloor);
//   trigger з полем floor: onFloor (де діє) + floor (куди переносить).
// Спрацьовує, коли гравець, що стоїть на поверсі onFloor, ВХОДИТЬ у зону ззовні.
const isNum = (v) => Number.isFinite(v);
const transitions = [];
for (const c of raw.collisions) {
  if (c.shape !== "poly") continue;
  let onFloor, toFloor;
  if (c.type === "floorTransition") {
    onFloor = isNum(c.fromFloor) ? c.fromFloor : isNum(c.onFloor) ? c.onFloor : 1;
    toFloor = isNum(c.toFloor) ? c.toFloor : onFloor + 1;
  } else if (c.type === "trigger" && isNum(c.floor)) {
    onFloor = isNum(c.onFloor) ? c.onFloor : 1;
    toFloor = c.floor;
  } else continue;
  transitions.push({ id: c.id, onFloor, toFloor, pts: c.pts.map((q) => [q.x, q.y]) });
}
// Сходи: зона "вгору" (onFloor < toFloor) і найближча до неї зона "вниз" на ті самі поверхи — це два КІНЦІ
// одних сходів. Поверх міняється на СЕРЕДИНІ сходів (див. server/game/Movement.ts), а не при вході в зону.
// Зони, яким не знайшлась пара, лишаються звичайними переходами (миттєва зміна поверху при вході).
const centroid = (pts) => [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
const stairs = [];
const pairedIds = new Set();
for (const up of transitions.filter((t) => t.toFloor > t.onFloor)) {
  let best = null, bestD = Infinity;
  for (const dn of transitions) {
    if (pairedIds.has(dn.id) || dn.onFloor !== up.toFloor || dn.toFloor !== up.onFloor) continue;
    const a = centroid(up.pts), c = centroid(dn.pts);
    const d = Math.hypot(a[0] - c[0], a[1] - c[1]);
    if (d < bestD) { bestD = d; best = dn; }
  }
  if (!best) continue;
  pairedIds.add(up.id); pairedIds.add(best.id);
  const a0 = centroid(up.pts), b0 = centroid(best.pts);
  // Кінець сходів зони c119 лежить на краю плити; рейку продовжуємо вздовж осі, поки не опинимось НА плиті верхнього поверху.
  const len = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1;
  const ex = (b0[0] - a0[0]) / len, ey = (b0[1] - a0[1]) / len;
  const onMask = (x, y) => floorMask.some(([f, cx, cy, hw, hh]) => f === up.toFloor && Math.abs(x - cx) / (hw + 8) + Math.abs(y - cy) / (hh + 4) <= 1);
  let top = b0;
  for (let k = 0; k <= 60; k++) { const q = [b0[0] + ex * k, b0[1] + ey * k]; if (onMask(q[0], q[1])) { top = [q[0] + ex * 2, q[1] + ey * 2]; break; } }
  stairs.push({ id: up.id + "+" + best.id, low: up.onFloor, high: up.toFloor, a: a0, b: b0, top });
}
const looseTransitions = transitions.filter((t) => !pairedIds.has(t.id));

const spawns = (raw.spawns || []).map((s) => ({ x: s.x, y: s.y }));

if (missingTiles.size) warnings.push(`${[...missingTiles.values()].reduce((a, b) => a + b, 0)} розміщень посилаються на тайли, яких немає у файлі карти (${[...missingTiles.keys()].join(", ")}) — вони НЕ потрапили в гру. Експорт редактора не віддав для них картинок.`);
if (unknownTags.size) warnings.push(`теги, яких немає в map-src/tags.json (ігноруються): ${[...unknownTags].join(", ")}`);
if (conflictTiles.size) warnings.push(`тайли з суперечливими тегами (і «під», і «над» гравцем): ${[...conflictTiles].join(", ")}`);
if (!anyFloorEffect) warnings.push('У карті немає жодного тайла з тегом-підлогою (floor): підлоги малюватимуться як звичайні тайли, а «я в будинку» не визначатиметься. Постав тег «Підлога» на папку «Ромби».');
if (dupPlacements) warnings.push(`${dupPlacements} розміщень — дубль того самого тайла в тій самій точці (пропущено)`);
for (const n of warnedNoCollision) warnings.push(`тайл ${n}: не вдалося визначити форму низу — колізії не створено`);
// --- 5. Перевірки карти ----------------------------------------------------------------------
for (const t of transitions) if (!pairedIds.has(t.id)) warnings.push(`зона переходу ${t.id} (${t.onFloor}→${t.toFloor}) не має пари для сходів — працює як миттєвий перехід`);
for (const st of stairs) {
  if (st.top === st.b) warnings.push(`сходи ${st.id}: вгорі не знайдено плитки підлоги поверху ${st.high} — гравцю нікуди зійти`);
}
const kindOf = (pl) => tiles[pl[0]].kind;
const kindCounts = {};
for (const pl of placements) kindCounts[kindOf(pl) || "—"] = (kindCounts[kindOf(pl) || "—"] || 0) + 1;

console.log(`Автоколізій: ${autoPolys.length}; дверей: ${doors.length}`);
console.log("Види розміщень:", JSON.stringify(kindCounts));
if (warnings.length) console.log(`\nПОПЕРЕДЖЕННЯ (${warnings.length}):\n` + warnings.map((w) => "  - " + w).join("\n"));
if (errors.length) {
  console.error(`\nПОМИЛКИ (${errors.length}) — карту НЕ збудовано, старі файли гри не змінено:\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

// --- 6. Запис файлів -------------------------------------------------------------------------
fs.rmSync(OUT_TILES, { recursive: true, force: true });
fs.mkdirSync(OUT_TILES, { recursive: true });
for (const [id, buf] of pngOut) fs.writeFileSync(path.join(OUT_TILES, `${id}.png`), buf);
fs.writeFileSync("data/server-map.json", JSON.stringify({ name: raw.name, bounds, collisions, transitions: looseTransitions, stairs, floorMask, spawns, doors }));
fs.writeFileSync("public/assets/map.json", JSON.stringify({ format: 8, name: raw.name, bounds, tiles, groups: groups.map(([, g]) => g), buildings: [...buildingByName.values()], doors: doors.map((d) => ({ id: d.id, floor: d.floor, cx: d.cx, cy: d.cy })), placements }));

// Для режиму ?debug у клієнті (малює колізії поверх карти). Грі НЕ потрібен.
fs.writeFileSync("public/assets/debug-collisions.json", JSON.stringify(collisions.map((c) => c.pts)));

console.log(`Карта "${raw.name}": ${placements.length} тайлів, ${Object.keys(tiles).length} картинок, ${collisions.length} колізій (по поверхах: ${JSON.stringify(collisions.reduce((a, c) => ((a[c.floor] = (a[c.floor] || 0) + 1), a), {}))}), ${looseTransitions.length} переходів, ${stairs.length} сходів, ${floorMask.length} плиток підлоги поверхів 2+, ${spawns.length} спавнів`);
console.log("Межі:", bounds);
