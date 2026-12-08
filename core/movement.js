/* core/movement.js — колізії персонажа і переходи між поверхами (сходи). Без DOM.
   Це логіка «Перегляду» редактора (js/preview.js: pvColliders, pvShapeHas, pvBlockedAt, pvMoveToRaw,
   pvUpdateFloorByZones), винесена як чисті функції. Колізії й переходи малюються в редакторі — гра лише виконує їх.

   data  = { collisions, placements, frameCollisions, tiles }  — з файлу експорту редактора
           (tiles потрібні лише щоб знати, скільки кадрів у тайла; frameCollisions — похідні дані редактора).
   st    = { x, y, floor, zone }   — стан персонажа: НОГИ в координатах клітинки, поверх, id зони переходу, у якій він стоїть.
   Двері: хост каже, який кадр зараз показує розміщення: frameOf(placementId) -> 0 (закриті) | 1 (відчинені). */
(function(root){
  var SortRules = root.SortRules || (typeof require === 'function' ? require('./sort.js') : null);

  // Еліпс ніг 16x8: точки перевірки навколо (x,y). Як PV_FOOT в редакторі.
  var FOOT = [[0,0],[8,0],[-8,0],[0,4],[0,-4],[5.6,2.8],[-5.6,2.8],[5.6,-2.8],[-5.6,-2.8]];
  var STEP = 2; // крок руху, px: впирається й ковзає, крізь тонку стіну не телепортується

  function pointInPoly(x, y, pts){
    var inside = false;
    for(var i = 0, j = pts.length - 1; i < pts.length; j = i++){
      var xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if(((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function shapeHas(s, x, y){
    if(s.shape === 'circle'){ var dx = x - s.x, dy = y - s.y; return dx*dx + dy*dy <= s.r*s.r; }
    if(s.shape === 'poly') return pointInPoly(x, y, s.pts);
    return x >= Math.min(s.x0, s.x1) && x <= Math.max(s.x0, s.x1) && y >= Math.min(s.y0, s.y1) && y <= Math.max(s.y0, s.y1);
  }
  function blockedAt(cols, x, y){
    for(var k = 0; k < FOOT.length; k++) for(var i = 0; i < cols.length; i++) if(shapeHas(cols[i], x + FOOT[k][0], y + FOOT[k][1])) return true;
    return false;
  }

  function floorOfPlacement(p){ return p.isRoof ? 1000 : ((p.floor >= 1) ? Math.min(15, Math.floor(p.floor)) : 1); }

  // Індекс для швидкого доступу: суцільні колізії по поверхах, колізії кадрів по розміщеннях, зони переходів.
  function makeIndex(data){
    var solid = {}, transitions = [], frames = {}, framesByPlacement = {};
    (data.collisions || []).forEach(function(s){
      var type = s.type || 'solid';
      if(type === 'floorTransition') transitions.push(s);
      if(type !== 'solid') return;
      var f = s.onFloor || 1; (solid[f] = solid[f] || []).push(s);
    });
    var placementFloor = {}, placementTile = {};
    (data.placements || []).forEach(function(p){ if(p.id != null){ placementFloor[p.id] = floorOfPlacement(p); placementTile[p.id] = p.tileId; } });
    (data.frameCollisions || []).forEach(function(c){
      var pid = c.placementId, fl = placementFloor[pid];
      if(fl == null || fl >= 1000) return;                     // дах не блокує
      if((c.type || 'solid') !== 'solid') return;
      var list = framesByPlacement[pid] || (framesByPlacement[pid] = { floor:fl, tileId:placementTile[pid], byFrame:{} });
      (list.byFrame[c.frame] = list.byFrame[c.frame] || []).push(c);
    });
    var frameCount = {};
    Object.keys(data.tiles || {}).forEach(function(id){ var t = data.tiles[id]; if(t && t.frames) frameCount[id] = t.frames.length; });
    return { solid:solid, transitions:transitions, framesByPlacement:framesByPlacement, frameCount:frameCount };
  }

  // Колізії, що діють на поверсі зараз: суцільні + поточні кадри анімованих об'єктів (двері).
  function colliders(index, floor, frameOf){
    var out = (index.solid[floor] || []).slice();
    for(var pid in index.framesByPlacement){
      var e = index.framesByPlacement[pid];
      if(e.floor !== floor) continue;
      var fi = frameOf ? (frameOf(pid) | 0) : 0, n = index.frameCount[e.tileId];
      if(n != null && fi >= n) fi = 0;                          // як у редакторі: нема такого кадру -> кадр 0
      var l = e.byFrame[fi]; if(l) for(var i = 0; i < l.length; i++) out.push(l[i]);
    }
    return out;
  }

  // Рух до (tx,ty) від (x,y): дрібні кроки, упирається й ковзає вздовж колізії; якщо вже стоїть усередині колізії — вільно виходить.
  function moveRaw(cols, x, y, tx, ty){
    if(!cols.length || blockedAt(cols, x, y)) return { x:tx, y:ty };
    var px = x, py = y, dx = tx - px, dy = ty - py;
    var n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / STEP)), sx = dx / n, sy = dy / n;
    for(var i = 0; i < n; i++){
      var nx = px + sx, ny = py + sy;
      if(!blockedAt(cols, Math.round(nx), Math.round(ny))){ px = nx; py = ny; }
      else if(sx && !blockedAt(cols, Math.round(nx), Math.round(py))){ px = nx; }
      else if(sy && !blockedAt(cols, Math.round(px), Math.round(ny))){ py = ny; }
    }
    return { x:Math.round(px), y:Math.round(py) };
  }

  // Переходи поверхів (колізії типу floorTransition). Поки персонаж у зоні СВОГО поверху (onFloor = fromFloor = його поверх) — лишається.
  // Вийшов із неї в зону-партнер (toFloor = його поверх) — міняє поверх на fromFloor партнера. Вийшов у нікуди — поверх не змінюється.
  function zoneFrom(z){ return z.fromFloor ? z.fromFloor : (z.onFloor || 1); }
  function updateFloor(index, st){
    var zs = index.transitions;
    if(!zs.length){ st.zone = null; return st; }
    function own(){
      for(var i = 0; i < zs.length; i++){ var z = zs[i]; if((z.onFloor || 1) === st.floor && zoneFrom(z) === st.floor && shapeHas(z, st.x, st.y)) return z; }
      return null;
    }
    var o = own();
    if(o){ st.zone = o.id; return st; }
    if(!st.zone) return st;
    st.zone = null;
    for(var i = 0; i < zs.length; i++){
      var z = zs[i];
      if(z.toFloor === st.floor && zoneFrom(z) !== st.floor && shapeHas(z, st.x, st.y)){
        st.floor = zoneFrom(z);
        var o2 = own(); st.zone = o2 ? o2.id : null;
        return st;
      }
    }
    return st;
  }

  // Один рух персонажа (змінює st): колізії свого поверху, потім перехід поверху. opts.collide === false — вільний рух.
  function step(index, st, tx, ty, opts){
    opts = opts || {};
    if(opts.collide === false){ st.x = tx; st.y = ty; return st; }
    var p = moveRaw(colliders(index, st.floor, opts.frameOf), st.x, st.y, tx, ty);
    st.x = p.x; st.y = p.y;
    return updateFloor(index, st);
  }

  var api = { FOOT:FOOT, STEP:STEP, pointInPoly:pointInPoly, shapeHas:shapeHas, blockedAt:blockedAt, makeIndex:makeIndex,
              colliders:colliders, moveRaw:moveRaw, updateFloor:updateFloor, step:step };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TWMove = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
