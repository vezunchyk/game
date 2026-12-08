// Звіряє ядро з ПРАВДИВИМ кодом редактора на реальній карті: порядок малювання (без актора і з актором у різних місцях).
// Запуск: node core/tests/parity.js <шлях до TileWeaver-main> <шлях до карти .json (експорт редактора)>
const vm = require('vm'), fs = require('fs'), path = require('path');
const ed = process.argv[2], mapFile = process.argv[3];
if(!ed || !mapFile){ console.error('node parity.js <TileWeaver dir> <map.json>'); process.exit(2); }
const raw = JSON.parse(fs.readFileSync(mapFile, 'utf8'));

// --- розмір картинок з dataURL (PNG IHDR) ---
function pngSize(url){ const b = Buffer.from(url.split(',')[1].slice(0, 64), 'base64'); return { w:b.readUInt32BE(16), h:b.readUInt32BE(20) }; }
const tiles = {};
for(const [id, t] of Object.entries(raw.tiles)){ const s = t.dataURL ? pngSize(t.dataURL) : { w:64, h:64 }; tiles[id] = Object.assign({}, t, { dataURL:undefined, w:s.w, h:s.h }); }

// --- редактор у vm ---
const ctx = { console, Map, Math, Object, Array, String, Number, Infinity, parseInt, Set, JSON };
ctx.window = ctx; vm.createContext(ctx);
const load = f => vm.runInContext(fs.readFileSync(path.join(ed, 'js', f), 'utf8'), ctx);
const edTiles = {}; for(const [id, t] of Object.entries(tiles)) edTiles[id] = Object.assign({}, t, { img:{ naturalWidth:t.w, naturalHeight:t.h, complete:true } });
ctx.project = { gridType:raw.gridType, cellSize:raw.cellSize, floorH:raw.floorH, tiles:edTiles, tileFolders:raw.tileFolders || [], placements:raw.placements, collisions:[], layers:raw.layers || [] };
ctx.pvs = { on:true, floor:1, x:0, y:0, fallback:false, inside:[], info:'' };
ctx.PV_ACTOR = { actor:1 }; ctx.PV_HALF_W = 24; ctx.PV_H = 64;
ctx.ISO_ASYM_BASE = 64; ctx.t = k => k; ctx.document = { getElementById:() => null };
ctx.getAnimFrameIndex = () => 0; ctx.hasLoopingTile = () => false;
load('sort.js'); load('floors.js'); load('geometry.js'); load('preview.js');

// --- ядро ---
const core = path.resolve(__dirname, '..');
const TWScene = require(core + '/scene.js');
const project = { gridType:raw.gridType, cellSize:raw.cellSize, floorH:raw.floorH, tiles, tileFolders:raw.tileFolders || [], placements:raw.placements };
const cctx = TWScene.makeContext(project);

const idOf = x => x && x.actor ? 'ACTOR' : x.id;
let fails = 0, checks = 0;
function same(name, a, b){
  checks++;
  if(a.length !== b.length){ fails++; console.log('FAIL', name, 'довжина', a.length, 'vs', b.length); return; }
  for(let i = 0; i < a.length; i++) if(a[i] !== b[i]){ fails++; console.log('FAIL', name, 'позиція', i, a[i], 'vs', b[i]); return; }
}

// 1. Без актора
ctx.pvs.on = false;
const edPlain = ctx.sortPlacements(raw.placements.slice()).map(idOf);
const coreNoActor = TWScene.order(cctx, raw.placements, []).order.map(o => o.p.id);
// «без актора»: editor вмикає запасне правило, лише якщо немає жодного тегу підлоги — так само робить ядро (ctx.fallback)
same('без актора (' + raw.placements.length + ' тайлів)', edPlain, coreNoActor);
ctx.pvs.on = true;

// 2. З актором: ноги на підлогах будинків (поверхи 1-2), біля стін, випадково
const grounds = raw.placements.filter(p => p.group && !p.isRoof && TWScene.isGround(cctx, p));
const spots = [];
grounds.forEach((p, i) => { if(i % Math.max(1, Math.floor(grounds.length / 40)) === 0){
  const b = require(core + '/geometry.js').bbox(cctx.grid, tiles[p.tileId], p, cctx.floorH);
  const f = TWScene.floorOf(p); const ly = (f - 1) * cctx.floorH;
  spots.push({ x:Math.round((b.x0 + b.x1) / 2), y:Math.round(b.y0 + 16.5 + ly), floor:f });
}});
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const bnd = { x0:-3025, x1:785, y0:-2416, y1:-527 };
for(let i = 0; i < 40; i++) spots.push({ x:Math.round(bnd.x0 + rnd() * (bnd.x1 - bnd.x0)), y:Math.round(bnd.y0 + rnd() * (bnd.y1 - bnd.y0)), floor:1 + Math.floor(rnd() * 2) });

let insideCount = 0;
spots.forEach((s, i) => {
  ctx.pvs.x = s.x; ctx.pvs.y = s.y; ctx.pvs.floor = s.floor; ctx.pvs.fallback = !ctx.pvAnyFloorTag();
  const edOrder = ctx.pvBuildOrder(raw.placements.slice()).map(idOf);
  const r = TWScene.order(cctx, raw.placements, [{ x:s.x, y:s.y, floor:s.floor }], { viewer:0 });
  if(r.inside.length) insideCount++;
  same('актор #' + i + ' (' + s.x + ',' + s.y + ' пов.' + s.floor + ')', edOrder, r.order.map(o => o.kind === 'actor' ? 'ACTOR' : o.p.id));
  const edInside = (ctx.pvs.inside || []).slice().sort().join(',');
  checks++; if(edInside !== r.inside.slice().sort().join(',')){ fails++; console.log('FAIL inside', i, edInside, 'vs', r.inside.join(',')); }
});
console.log(`перевірок: ${checks}, з них у будинку: ${insideCount} позицій; ` + (fails ? 'ПРОВАЛІВ: ' + fails : 'ВСЕ ЗБІГАЄТЬСЯ З РЕДАКТОРОМ'));
process.exit(fails ? 1 : 0);
