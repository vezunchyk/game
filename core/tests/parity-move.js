// Звіряє рух/колізії/сходи ядра з ПРАВДИВИМ кодом редактора («Перегляд» з галочкою «Колізії») на реальній карті.
// Запуск: node core/tests/parity-move.js <TileWeaver-main> <карта.json>
const vm = require('vm'), fs = require('fs'), path = require('path');
const ed = process.argv[2], mapFile = process.argv[3];
if(!ed || !mapFile){ console.error('node parity-move.js <TileWeaver dir> <map.json>'); process.exit(2); }
const raw = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
// SHIFT2=1: зсунути колізії 2-го поверху на H вниз — так, як вони лежать після перемальовування в новому редакторі (координати клітинки).
if(process.env.SHIFT2){ const H = raw.floorH || 64; raw.collisions.forEach(c => { if((c.onFloor || 1) === 2 && c.pts) c.pts.forEach(q => { q.y += H; }); }); }
function pngSize(url){ const b = Buffer.from(url.split(',')[1].slice(0, 64), 'base64'); return { w:b.readUInt32BE(16), h:b.readUInt32BE(20) }; }
const edTiles = {};
for(const [id, t] of Object.entries(raw.tiles)){ const s = t.dataURL ? pngSize(t.dataURL) : { w:64, h:64 }; edTiles[id] = Object.assign({}, JSON.parse(JSON.stringify(Object.assign({}, t, { dataURL:undefined }))), { img:{ naturalWidth:s.w, naturalHeight:s.h, complete:true } }); }

const ctx = { console, Map, Math, Object, Array, String, Number, Infinity, parseInt, Set, JSON };
ctx.window = ctx; vm.createContext(ctx);
const load = f => vm.runInContext(fs.readFileSync(path.join(ed, 'js', f), 'utf8'), ctx);
ctx.project = { gridType:raw.gridType, cellSize:raw.cellSize, floorH:raw.floorH, tiles:edTiles, tileFolders:raw.tileFolders || [],
  placements:JSON.parse(JSON.stringify(raw.placements)), collisions:JSON.parse(JSON.stringify(raw.collisions)), layers:raw.layers || [] };
ctx.pvs = { on:true, floor:1, x:0, y:0, fallback:false, inside:[], info:'', collide:true, zone:null };
ctx.PV_ACTOR = { actor:1 }; ctx.PV_HALF_W = 24; ctx.PV_H = 64;
ctx.ISO_ASYM_BASE = 64; ctx.t = k => k; ctx.document = { getElementById:() => null };
ctx.__frame = 0; ctx.getAnimFrameIndex = () => ctx.__frame; ctx.hasLoopingTile = () => false;
ctx.px = v => Math.round(v);
['sort.js', 'floors.js', 'geometry.js', 'tools/collision.js', 'ui/frame-collision.js', 'preview.js'].forEach(load);
ctx.getAnimFrameIndex = () => ctx.__frame;   // geometry.js перевизначив заглушку — ставимо знову
const fcs = ctx.twBuildFrameCollisions();            // похідні дані редактора (як у файлі експорту)

const core = path.resolve(__dirname, '..');
const M = require(core + '/movement.js');
const data = { collisions:raw.collisions, placements:raw.placements, frameCollisions:JSON.parse(JSON.stringify(fcs)), tiles:raw.tiles };
const index = M.makeIndex(data);

let seed = 987654321; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
let fails = 0, steps = 0, floorChanges = 0, blocked = 0;
const trans = raw.collisions.filter(c => c.type === 'floorTransition');
const starts = [];
trans.forEach(z => { const xs = z.pts.map(q => q.x), ys = z.pts.map(q => q.y); starts.push({ x:Math.round((Math.min(...xs) + Math.max(...xs)) / 2), y:Math.round((Math.min(...ys) + Math.max(...ys)) / 2), floor:z.onFloor || 1 }); });
raw.collisions.filter(c => c.type !== 'floorTransition').forEach((c, i) => { if(i % 4 === 0 && c.pts){ const q = c.pts[0]; starts.push({ x:q.x + 30, y:q.y + 20, floor:c.onFloor || 1 }); } });
for(let i = 0; i < 20; i++) starts.push({ x:-2500 + Math.round(rnd() * 3000), y:-2300 + Math.round(rnd() * 1700), floor:1 + (i % 2) });

const cen = z => { const xs = z.pts.map(q => q.x), ys = z.pts.map(q => q.y); return { x:Math.round((Math.min(...xs) + Math.max(...xs)) / 2), y:Math.round((Math.min(...ys) + Math.max(...ys)) / 2) }; };
// Прохід від зони до її партнера (сходи вгору і вниз): саме тут міняється поверх
const stairWalks = [];
trans.forEach(a => trans.forEach(b => { if(a !== b && a.toFloor === b.onFloor && b.toFloor === a.onFloor) stairWalks.push({ a:cen(a), b:cen(b), floor:a.onFloor }); }));
const dirs = [];
for(let a = 0; a < 8; a++) dirs.push(a * Math.PI / 4);
let directedChanges = 0;
for(const frame of [0, 1]) stairWalks.forEach((w, wi) => [0, 1, 2].forEach(jit => {
  ctx.__frame = frame;
  const sx = w.a.x + jit * 3, sy = w.a.y + (jit ? 2 : 0);
  ctx.pvs.x = sx; ctx.pvs.y = sy; ctx.pvs.floor = w.floor; ctx.pvs.zone = null; ctx.pvs.collide = true;
  const st = { x:sx, y:sy, floor:w.floor, zone:null };
  const L = Math.hypot(w.b.x - sx, w.b.y - sy), n = Math.ceil(L / 4) + 25;
  for(let k = 0; k < n; k++){
    const tx = Math.round(ctx.pvs.x + (w.b.x - sx) / L * 4), ty = Math.round(ctx.pvs.y + (w.b.y - sy) / L * 4), f0 = ctx.pvs.floor;
    ctx.pvMoveTo(tx, ty); M.step(index, st, tx, ty, { frameOf: () => frame }); steps++;
    if(ctx.pvs.floor !== f0){ floorChanges++; directedChanges++; }
    if(ctx.pvs.x !== st.x || ctx.pvs.y !== st.y || ctx.pvs.floor !== st.floor || (ctx.pvs.zone || null) !== (st.zone || null)){ fails++; console.log('FAIL сходи', wi, 'крок', k, ctx.pvs.x, ctx.pvs.y, ctx.pvs.floor, ctx.pvs.zone, '|', st.x, st.y, st.floor, st.zone); return; }
  }
}));
for(const frame of [0, 1]){
  ctx.__frame = frame;
  starts.slice(0, trans.length).forEach((s, si) => dirs.forEach(dir => {
    ctx.pvs.x = s.x; ctx.pvs.y = s.y; ctx.pvs.floor = s.floor; ctx.pvs.zone = null; ctx.pvs.collide = true;
    const st = { x:s.x, y:s.y, floor:s.floor, zone:null };
    for(let k = 0; k < 90; k++){
      const tx = Math.round(ctx.pvs.x + Math.cos(dir) * 6), ty = Math.round(ctx.pvs.y + Math.sin(dir) * 3), f0 = ctx.pvs.floor;
      ctx.pvMoveTo(tx, ty); M.step(index, st, tx, ty, { frameOf: () => frame }); steps++;
      if(ctx.pvs.floor !== f0){ floorChanges++; directedChanges++; }
      if(ctx.pvs.x !== st.x || ctx.pvs.y !== st.y || ctx.pvs.floor !== st.floor || (ctx.pvs.zone || null) !== (st.zone || null)){ fails++; console.log('FAIL напрямлений, кадр', frame, 'старт', si, 'dir', dir.toFixed(2), 'крок', k, ctx.pvs.x, ctx.pvs.y, ctx.pvs.floor, ctx.pvs.zone, '|', st.x, st.y, st.floor, st.zone); return; }
    }
  }));
}
for(const frame of [0, 1]){
  ctx.__frame = frame;
  starts.forEach((s, si) => {
    ctx.pvs.x = s.x; ctx.pvs.y = s.y; ctx.pvs.floor = s.floor; ctx.pvs.zone = null; ctx.pvs.collide = true;
    const st = { x:s.x, y:s.y, floor:s.floor, zone:null };
    let dir = rnd() * Math.PI * 2;
    for(let k = 0; k < 150; k++){
      if(k % 10 === 0) dir += (rnd() - 0.5) * 3;
      const len = 2 + rnd() * 10, tx = Math.round(ctx.pvs.x + Math.cos(dir) * len), ty = Math.round(ctx.pvs.y + Math.sin(dir) * len * 0.5);
      const f0 = ctx.pvs.floor, bx = ctx.pvs.x, by = ctx.pvs.y;
      ctx.pvMoveTo(tx, ty);
      M.step(index, st, tx, ty, { frameOf: () => frame });
      steps++; if(ctx.pvs.floor !== f0) floorChanges++; if(ctx.pvs.x !== tx || ctx.pvs.y !== ty) blocked++;
      if(ctx.pvs.x !== st.x || ctx.pvs.y !== st.y || ctx.pvs.floor !== st.floor || (ctx.pvs.zone || null) !== (st.zone || null)){
        fails++; console.log('FAIL кадр', frame, 'старт', si, 'крок', k, 'редактор', ctx.pvs.x, ctx.pvs.y, 'пов', ctx.pvs.floor, 'зона', ctx.pvs.zone, '| ядро', st.x, st.y, 'пов', st.floor, 'зона', st.zone);
        return;
      }
    }
  });
}
// --- Синтетична карта зі сходами: зона A (1->2) торкається зони B (2->1) + стіни на обох поверхах ---
{
  const R = (x0, y0, x1, y1, o) => Object.assign({ shape:'rect', x0, y0, x1, y1 }, o);
  const cols = [ R(0, 0, 40, 40, { id:'A', type:'floorTransition', onFloor:1, fromFloor:1, toFloor:2 }), R(40, 0, 80, 40, { id:'B', type:'floorTransition', onFloor:2, fromFloor:2, toFloor:1 }),
    R(-5, -20, 85, -10, { id:'w1', type:'solid', onFloor:1 }), R(-5, -20, 85, -10, { id:'w2', onFloor:2 }), R(100, 0, 110, 60, { id:'w3', onFloor:1 }), { id:'c1', shape:'circle', x:20, y:80, r:12, onFloor:2 } ];
  ctx.project.collisions = JSON.parse(JSON.stringify(cols)); ctx.project.placements = []; 
  const idx2 = M.makeIndex({ collisions:cols, placements:[], frameCollisions:[], tiles:{} });
  const walks = [ { x:20, y:20, floor:1, dx:6, dy:0 }, { x:60, y:20, floor:2, dx:-6, dy:0 }, { x:20, y:20, floor:1, dx:0, dy:-5 }, { x:20, y:20, floor:1, dx:6, dy:5 }, { x:60, y:20, floor:2, dx:-4, dy:9 }, { x:90, y:20, floor:1, dx:-6, dy:0 } ];
  walks.forEach((w, wi) => {
    ctx.pvs.x = w.x; ctx.pvs.y = w.y; ctx.pvs.floor = w.floor; ctx.pvs.zone = null; ctx.pvs.collide = true;
    const st = { x:w.x, y:w.y, floor:w.floor, zone:null }; let dx = w.dx, dy = w.dy;
    for(let k = 0; k < 60; k++){
      if(k === 30){ dx = -dx; dy = -dy; }               // туди й назад: поверх міняється в обидва боки
      const tx = ctx.pvs.x + dx, ty = ctx.pvs.y + dy, f0 = ctx.pvs.floor;
      ctx.pvMoveTo(tx, ty); M.step(idx2, st, tx, ty); steps++;
      if(ctx.pvs.floor !== f0){ floorChanges++; directedChanges++; }
      if(ctx.pvs.x !== st.x || ctx.pvs.y !== st.y || ctx.pvs.floor !== st.floor || (ctx.pvs.zone || null) !== (st.zone || null)){ fails++; console.log('FAIL синтетика', wi, 'крок', k, ctx.pvs.x, ctx.pvs.y, ctx.pvs.floor, ctx.pvs.zone, '|', st.x, st.y, st.floor, st.zone); return; }
    }
  });
}
console.log(`кроків: ${steps}, упирань у колізії: ${blocked}, змін поверху: ${floorChanges} (з напрямлених проходів через сходи: ${directedChanges}), колізій кадрів з редактора: ${fcs.length}; ` + (fails ? 'ПРОВАЛІВ: ' + fails : 'ВСЕ ЗБІГАЄТЬСЯ З РЕДАКТОРОМ'));
if(!floorChanges){ console.log('ПРОВАЛ: тест не пройшов жодного переходу поверху (порожня перевірка)'); process.exit(1); }
process.exit(fails ? 1 : 0);
