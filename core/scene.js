/* core/scene.js — порядок малювання карти і «я в будинку». Без DOM. Повторює js/preview.js редактора
   (drawClass, pvIsGround, pvInsideGroups, pvBuildOrder), але з явним контекстом замість глобальних project/pvs.

   Користування:
     var ctx = TWScene.makeContext(project);              // project: див. нижче
     var r = TWScene.order(ctx, project.placements, [{ id:'me', x, y, floor }], { viewer: 0 });
     r.order   — список {kind:'placement', p} і {kind:'actor', actor} у порядку малювання (від заднього до переднього)
     r.inside  — групи (будинки), у яких стоїть глядач
     TWScene.hiddenFor(p, r.inside, floor) — true, якщо тайл треба сховати (поверхи вище мого і дах мого будинку)

   project = { gridType, cellSize, floorH, tiles:{id:tile}, tileFolders:[{id,name,parentId,tag}], placements:[...] }
   tile    = як у geometry.js (з w, h). Координати актора: x, y — НОГИ у координатах клітинки (без підйому поверху);
             малювати актора треба в (x, y - TWGeometry.liftY...) — див. actorDrawPos. */
(function(root){
  var SortRules = root.SortRules || (typeof require === 'function' ? require('./sort.js') : null);
  var G = root.TWGeometry || (typeof require === 'function' ? require('./geometry.js') : null);

  function isFloorTag(v){ return typeof v === 'string' && v.trim().toLowerCase() === 'підлога'; }
  function floorH(project){ return project && project.floorH > 0 ? project.floorH : 64; }

  // Є хоч один тег «Підлога» (на розміщенні, тайлі чи папці)? Ні — діє запасне правило: папки «Ромби»/«Плита» = підлога.
  function anyFloorTag(project){
    if((project.placements || []).some(function(p){ return isFloorTag(p.tag); })) return true;
    if(Object.keys(project.tiles || {}).some(function(id){ return isFloorTag(project.tiles[id].tag); })) return true;
    return (project.tileFolders || []).some(function(f){ return isFloorTag(f.tag); });
  }

  function makeContext(project){
    var folders = {};
    (project.tileFolders || []).forEach(function(f){ folders[f.id] = f; });
    return { project:project, grid:{ gridType:project.gridType, cellSize:project.cellSize }, floorH:floorH(project),
             folders:folders, fallback:!anyFloorTag(project), classMemo:new Map(), groundMemo:new Map() };
  }

  // Клас тайла за його тегом, потім за тегами папок вгору (найближча папка важливіша).
  function tileClass(ctx, tileId){
    if(ctx.classMemo.has(tileId)) return ctx.classMemo.get(tileId);
    var t = ctx.project.tiles[tileId], res = -1;
    if(t){
      res = SortRules.classFromTag(t.tag);
      var fid = t.folderId;
      for(var n = 0; res < 0 && fid && n < 50; n++){
        var f = ctx.folders[fid]; if(!f) break;
        res = SortRules.classFromTag(f.tag);
        if(res < 0 && ctx.fallback && /^(ромби|плита)$/i.test(String(f.name || '').trim())) res = SortRules.CLS.FLOOR;
        fid = f.parentId;
      }
    }
    if(res < 0) res = SortRules.CLS.STAND;
    ctx.classMemo.set(tileId, res);
    return res;
  }
  function drawClass(ctx, p){
    if(p.shadowOf) return SortRules.CLS.SHADOW;
    var c = SortRules.classFromTag(p.tag);
    return c >= 0 ? c : tileClass(ctx, p.tileId);
  }

  // Тайл — «підлога» (для визначення «я в будинку»): тег підлоги, або запасне правило з папками Ромби/Плита.
  function tileIsGround(ctx, tileId){
    if(ctx.groundMemo.has(tileId)) return ctx.groundMemo.get(tileId);
    var t = ctx.project.tiles[tileId], res = false;
    if(t){
      if(isFloorTag(t.tag)) res = true;
      var fid = t.folderId;
      for(var n = 0; !res && fid && n < 50; n++){
        var f = ctx.folders[fid]; if(!f) break;
        if(isFloorTag(f.tag) || (ctx.fallback && /^(ромби|плита)$/i.test(String(f.name || '').trim()))) res = true;
        fid = f.parentId;
      }
    }
    ctx.groundMemo.set(tileId, res);
    return res;
  }
  function isGround(ctx, p){ return isFloorTag(p.tag) || tileIsGround(ctx, p.tileId); }

  // Поверх у групі (дах = 1000). Без групи поверху немає, але функція дає 1 — як у редакторі.
  function floorOf(p){ return p.isRoof ? 1000 : ((p.floor >= 1) ? Math.min(15, Math.floor(p.floor)) : 1); }

  function sortLine(ctx, p){ return G.sortLine(ctx.grid, ctx.project.tiles[p.tileId], p); }

  function item(ctx, p, n){
    return { p:p, cls:drawClass(ctx, p), group:p.group || null, floor:p.group ? floorOf(p) : 1,
             y:sortLine(ctx, p), z:p.z || 0, n:n };
  }

  // Групи, у яких стоїть актор: ноги на ромбі «Підлоги» цієї групи на його поверсі (запас 8x4 px).
  function insideGroups(ctx, placements, x, y, floor){
    var set = {}, ly = SortRules.liftY(floor, ctx.floorH);
    placements.forEach(function(p){
      if(!p.group || p.isRoof || set[p.group]) return;
      if(floorOf(p) !== floor || !isGround(ctx, p)) return;
      var b = G.bbox(ctx.grid, ctx.project.tiles[p.tileId], p, ctx.floorH);
      var cx = (b.x0 + b.x1) / 2, cy = b.y0 + 16.5, hw = (b.x1 - b.x0) / 2, hh = 16.5;
      if(Math.abs(x - cx) / (hw + 8) + Math.abs(y - ly - cy) / (hh + 4) <= 1) set[p.group] = true;
    });
    return set;
  }

  // Тайл сховано, якщо глядач у його будинку і тайл — дах або поверх вище глядача.
  function hiddenFor(p, inside, viewerFloor){
    return !!(p.group && inside[p.group] && (p.isRoof || floorOf(p) > viewerFloor));
  }

  // Де малювати актора на екрані: ноги піднято на поверх.
  function actorDrawPos(ctx, actor){ return { x:actor.x, y:actor.y - SortRules.liftY(actor.floor, ctx.floorH) }; }

  // Повний порядок малювання. actors: [{x, y, floor, ...}]. opts.viewer — індекс актора-глядача (за ним ховаються поверхи); -1/немає — нічого не ховаємо.
  // Актор — звичайний СТОЯЧИЙ елемент: лінія сортування = y ніг, поверх = його поверх; усередині будинку належить групі будинку.
  function order(ctx, placements, actors, opts){
    actors = actors || []; opts = opts || {};
    var viewer = (opts.viewer == null) ? -1 : opts.viewer, v = actors[viewer];
    var insideV = v ? insideGroups(ctx, placements, v.x, v.y, v.floor) : {};
    var items = [], n = 0;
    placements.forEach(function(p){
      if(v && hiddenFor(p, insideV, v.floor)) return;
      items.push(item(ctx, p, n++));
    });
    actors.forEach(function(a, i){
      var ins = (i === viewer) ? insideV : insideGroups(ctx, placements, a.x, a.y, a.floor), grp = null;
      for(var k in ins){ if(ins[k]){ grp = k; break; } }
      items.push({ p:a, actor:true, cls:SortRules.CLS.STAND, group:grp, floor:a.floor, y:a.y, z:1e9, n:n++ });
    });
    SortRules.sortItems(items);
    return {
      order: items.map(function(it){ return it.actor ? { kind:'actor', actor:it.p } : { kind:'placement', p:it.p }; }),
      inside: Object.keys(insideV)
    };
  }

  var api = { makeContext:makeContext, anyFloorTag:anyFloorTag, tileClass:tileClass, drawClass:drawClass, isGround:isGround,
              floorOf:floorOf, sortLine:sortLine, insideGroups:insideGroups, hiddenFor:hiddenFor, actorDrawPos:actorDrawPos, order:order };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TWScene = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
