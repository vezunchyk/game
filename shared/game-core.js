/* js/game-core.js — ядро гри: ті самі формули, що в редакторі TileWeaver, без DOM.
   Підключати після js/sort.js. Працює і в браузері (window.GameCore), і в Node (require).

   Це ВИТЯГ з редактора, а не нова логіка: геометрія тайла (geometry.js), порядок малювання (preview.js + sort.js),
   колізії й переходи між РІВНЯМИ (preview.js). Звіряється з редактором тестом tests/parity.py.
   Порядок малювання: рівень шару -> тег -> y -> позиція шару -> номер (js/sort.js). Поверх групи (будинку) порядок не чіпає.
   Опис правил і формату даних: GAME-SPEC.md.

   «Світ» (world) будується з JSON-експорту редактора:
     var W = GameCore.makeWorld(exportJson, { <tileId>: { w: <ширина PNG>, h: <висота PNG> }, ... });
   Розмір PNG кожного тайла гра знає після завантаження картинки (naturalWidth/naturalHeight). */
(function(root){
  'use strict';
  var S = root.SortRules || (typeof require === 'function' ? require('./sort.js') : null);
  if(!S) throw new Error('GameCore: спершу підключи js/sort.js');

  var ISO_ASYM_BASE = 64;
  var ACTOR = { actor: true };                       // маркер персонажа у списку малювання
  var FOOT = [[0,0],[6,0],[-6,0],[0,3],[0,-3],[4.2,2.1],[-4.2,2.1],[4.2,-2.1],[-4.2,-2.1]]; // еліпс ніг 12x6 (у грі менші за редакторські 16x8 — навмисно)

  // ---------- світ ----------
  function makeWorld(data, sizes){
    var W = {
      gridType: data.gridType || 'iso', cellSize: data.cellSize || 64,
      tiles: data.tiles || {}, folders: data.tileFolders || [],
      placements: data.placements || [], collisions: data.collisions || [],
      size: sizes || {}, layers: {}
    };
    (data.layers || []).forEach(function(l, i){ W.layers[l.id] = { level: S.layerLevel(l), li: i }; });
    return W;
  }
  function setImageSize(W, tileId, w, h){ W.size[tileId] = { w: w, h: h }; }

  // ---------- поверх групи та рівень шару ----------
  // Поверх групи (будинку) — лише для ховання верхніх поверхів/даху й переходів; на порядок малювання НЕ впливає.
  function floorOf(p){ return p.isRoof ? 1000 : ((p.floor >= 1) ? Math.min(15, Math.floor(p.floor)) : 1); }
  // Рівень шару розміщення (порядок малювання). Експорт редактора вписує його в p.level; інакше береться з шарів.
  function layerInfo(W, p){ return W.layers[p.layerId] || { level: 0, li: 0 }; }
  function levelOf(W, p){ return (typeof p.level === 'number' && isFinite(p.level)) ? p.level : layerInfo(W, p).level; }

  // ---------- геометрія ----------
  function diamondVertices(W){
    if(W.gridType === 'isoAsym'){
      var s = W.cellSize / ISO_ASYM_BASE;
      return [ {x:0*s,y:-16*s}, {x:30*s,y:-1*s}, {x:-2*s,y:15*s}, {x:-32*s,y:0*s} ];
    } else if(W.gridType === 'iso' || W.gridType === 'isoPixel'){
      var hw = W.cellSize / 2, hh = W.cellSize / 4;
      return [ {x:0,y:-hh}, {x:hw,y:0}, {x:0,y:hh}, {x:-hw,y:0} ];
    }
    var cs = W.cellSize;
    return [ {x:0,y:-cs/2}, {x:cs/2,y:0}, {x:0,y:cs/2}, {x:-cs/2,y:0} ];
  }
  function pointOnDiamond(W, t){
    var verts = diamondVertices(W);
    t = ((t % 1) + 1) % 1;
    var seg = t * 4, i0 = Math.floor(seg) % 4, i1 = (i0 + 1) % 4, f = seg - Math.floor(seg);
    var a = verts[i0], b = verts[i1];
    return { x: Math.round(a.x + (b.x - a.x) * f), y: Math.round(a.y + (b.y - a.y) * f) };
  }
  function tilePivot(tile){
    if(tile && tile.pivotX != null && tile.pivotY != null) return { x: tile.pivotX, y: tile.pivotY };
    if(tile && tile.anchor === 'bottom') return { x: 0.5, y: 1 };
    return { x: 0.5, y: 0.5 };
  }
  // Точка прив'язки тайла відносно x,y розміщення = точка на ромбі (edgeAnchorT / gridAnchor) + (ancDx, ancDy)
  function baseAnchor(W, tile, frame){
    if(!tile) return { x:0, y:0 };
    if(frame && frame.anchorMode) return (frame.anchorMode === 'edge' && typeof frame.edgeAnchorT === 'number') ? pointOnDiamond(W, frame.edgeAnchorT) : { x:0, y:0 };
    if(typeof tile.edgeAnchorT === 'number') return pointOnDiamond(W, tile.edgeAnchorT);
    var a = tile.gridAnchor;
    if(!a || a === 'center') return { x:0, y:0 };
    var v = diamondVertices(W), i = { top:0, right:1, bottom:2, left:3 }[a];
    return i == null ? { x:0, y:0 } : { x: Math.round(v[i].x), y: Math.round(v[i].y) };
  }
  // frame — кадр із tile.frames зі своєю прив'язкою (anchorMode/edgeAnchorT); без аргументу для тайла з кадрами береться перший
  function anchor(W, tile, frame){
    if(frame === undefined && hasVariableFrames(tile)) frame = tile.frames[0];
    var o = baseAnchor(W, tile, frame);
    if(tile && (tile.ancDx || tile.ancDy)) return { x: o.x + (tile.ancDx || 0), y: o.y + (tile.ancDy || 0) };
    return o;
  }
  function hasVariableFrames(tile){ return !!(tile && Array.isArray(tile.frames) && tile.frames.length > 1); }
  function frameAt(tile, idx){ return (tile && tile.frames && tile.frames.length) ? tile.frames[Math.max(0, Math.min(tile.frames.length - 1, idx))] : null; }

  // Поточний кадр анімації розміщення. Фіксований кадр (p.animFrame, 0-based) завжди головніший.
  // clock = { now, start, plays: { <placementId>: { t0, dur } } } — як у редакторі; без clock — стан спокою (0).
  function frameIndex(tile, p, clock){
    if(!tile || !tile.animFrames || tile.animFrames < 2) return 0;
    if(p && p.animFrame != null) return Math.max(0, Math.min(tile.animFrames - 1, p.animFrame | 0));
    if(!clock || !p) return 0;
    var ms = tile.animFrameMs || 150;
    if(tile.animLoop) return Math.floor((clock.now - (clock.start || 0)) / ms) % tile.animFrames;
    var a = clock.plays && clock.plays[p.id]; if(!a) return 0;
    var el = clock.now - a.t0; if(el >= a.dur) return 0;
    return Math.min(tile.animFrames - 1, Math.floor(el / ms));
  }

  // Рамка тайла на екрані (там, де він намальований). frameIdx — поточний кадр (для тайлів із кадрами різної ширини).
  function box(W, p, frameIdx){
    var tile = W.tiles[p.tileId], sz = W.size[p.tileId];
    var iw = sz ? sz.w : 64, ih = sz ? sz.h : 64, pv;
    if(hasVariableFrames(tile)){
      var f = frameAt(tile, frameIdx || 0); iw = f.w; pv = { x: f.pivotX, y: f.pivotY };
    } else {
      if(tile && tile.animFrames > 1) iw = iw / tile.animFrames;
      pv = tilePivot(tile);
    }
    var w = iw * p.scaleX, h = ih * p.scaleY, ga = hasVariableFrames(tile) ? anchor(W, tile, frameAt(tile, frameIdx || 0)) : anchor(W, tile);
    var ax = p.x + ga.x, ay = p.y + ga.y;
    var x0 = ax - w * pv.x, y0 = ay - h * pv.y;
    return { x0:x0, y0:y0, x1:x0+w, y1:y0+h, w:w, h:h, pv:pv };
  }
  // «Офіційна» рамка (для сітки/колізій/детекції «всередині будинку»): для тайлів із кадрами — перший кадр.
  function officialBox(W, p){ return box(W, p, 0); }

  // Параметри малювання одного розміщення (canvas 2D). Порядок перетворень — як у редакторі:
  //   translate(pcx, pcy) -> rotate(rot) -> scale(flipX?-1:1, flipY?-1:1) -> transform(1,0,skewX,1,0,0) -> drawImage(img, sx,0,sw,sh, -bw*pvx,-bh*pvy, bw,bh)
  // Без повороту/віддзеркалення/нахилу: drawImage(img, sx,0,sw,sh, bx,by,bw,bh).
  function drawParams(W, p, frameIdx){
    var tile = W.tiles[p.tileId], sz = W.size[p.tileId] || { w:64, h:64 };
    var fi = frameIdx != null ? frameIdx : frameIndex(tile, p), sx = 0, sw = sz.w, anim = tile && tile.animFrames > 1;
    if(hasVariableFrames(tile)){ var vf = frameAt(tile, fi); sw = vf.w; sx = vf.x; }
    else if(anim){ sw = sz.w / tile.animFrames; sx = fi * sw; }
    var b = box(W, p, fi), bx = Math.round(b.x0), by = Math.round(b.y0);
    var rot = (p.rotation || 0) * Math.PI / 180, skewX = p.skewX || 0;
    return { sx:sx, sy:0, sw:sw, sh:sz.h, bx:bx, by:by, bw:b.w, bh:b.h, pvx:b.pv.x, pvy:b.pv.y,
             pcx: bx + b.w * b.pv.x, pcy: by + b.h * b.pv.y,
             rot:rot, flipX:!!p.flipX, flipY:!!p.flipY, skewX:skewX, transformed: !!(rot || p.flipX || p.flipY || skewX) };
  }

  // ---------- класи малювання (теги) ----------
  function folderById(W, id){ for(var i = 0; i < W.folders.length; i++) if(W.folders[i].id === id) return W.folders[i]; return null; }
  // Клас тайла за тегом тайла, потім папок угору. Жодних здогадок за назвою папки.
  function tileClass(W, tileId){
    var t = W.tiles[tileId], res = -1;
    if(t){
      res = S.classFromTag(t.tag);
      var fid = t.folderId;
      for(var n = 0; res < 0 && fid && n < 50; n++){
        var f = folderById(W, fid); if(!f) break;
        res = S.classFromTag(f.tag);
        fid = f.parentId;
      }
    }
    return res < 0 ? S.CLS.STAND : res;
  }
  function placementClass(W, p){
    if(p.shadowOn !== undefined) return p.shadowCls; // тінь на сусідньому обʼєкті: клас приймача
    if(p.shadowOf) return S.CLS.SHADOW;
    var c = S.classFromTag(p.tag);
    return c >= 0 ? c : tileClass(W, p.tileId);
  }
  // «Підлога» у значенні детекції будинку: клас ПІДЛОГА (тег на розміщенні, тайлі чи папці)
  function isGround(W, p){ return placementClass(W, p) === S.CLS.FLOOR; }

  // ---------- порядок малювання ----------
  // Лінія сортування = Y точки прив'язки ПОКАЗАНОГО кадру (у кожного кадру своя прив'язка до ромба); clock — як у drawParams/frameIndex
  function sortY(W, p, clock){
    if(p.shadowOn !== undefined) return p.shadowY; // одразу після приймача (його лінія +0.01)
    var t = W.tiles[p.tileId];
    var ga = t ? anchor(W, t, hasVariableFrames(t) ? frameAt(t, frameIndex(t, p, clock)) : undefined) : { x:0, y:0 };
    // Тайл з розрізом на 2 частини (2 точки сортування): для «цілого» розміщення — середина відрізка A-B (кожна частина окремо див. drawOrder)
    var lw = lineWorld(W, p);
    return lw ? S.lineMidY(lw) : p.y + ga.y;
  }
  // Відрізок A-B лінії сортування розміщення у світових координатах; null — лінії немає (вимкнена або тайл із кадрами різної ширини)
  function lineWorld(W, p){
    var t = W.tiles[p.tileId];
    if(!t || !S.lineActive(t) || hasVariableFrames(t)) return null;
    var d = drawParams(W, p, 0);
    return S.lineWorld(t.sortLine, { pcx:d.pcx, pcy:d.pcy, bw:d.bw, bh:d.bh, pvx:d.pvx, pvy:d.pvy, rot:d.rot, flipX:d.flipX, flipY:d.flipY, skewX:d.skewX });
  }
  // Картинка для малювання розміщення: для частини розрізу (p.sortPart 0/1) — маска цієї частини (null — не малювати), інакше сама img
  function partImage(W, p, img){
    var t = W.tiles[p.tileId];
    return (p.sortPart === undefined || !t) ? img : S.partImage(t, img, p.sortPart);
  }
  function item(W, p, n, clock){
    var inf = layerInfo(W, p);
    return { p:p, cls:placementClass(W, p), level:levelOf(W, p), li:inf.li, y:sortY(W, p, clock), n:n };
  }
  // actor = { x, y, level } — ноги персонажа і його РІВЕНЬ. Повертає масив розміщень у порядку малювання (знизу вгору)
  // з маркером GameCore.ACTOR на місці персонажа. Без actor — лише тайли.
  // Групи, у яких стоїть персонаж: ноги на ромбі «Підлоги» групи НА ЙОГО РІВНІ. Значення = поверх групи цього тайла.
  function insideGroups(W, actor){
    var set = {};
    W.placements.forEach(function(p){
      if(!p.group || p.isRoof) return;
      if(levelOf(W, p) !== actor.level || !isGround(W, p)) return;
      var b = officialBox(W, p), cx = (b.x0 + b.x1) / 2, cy = b.y0 + 16.5, hw = (b.x1 - b.x0) / 2, hh = 16.5;
      if(Math.abs(actor.x - cx) / (hw + 8) + Math.abs(actor.y - cy) / (hh + 4) <= 1){
        var fl = floorOf(p);
        if(set[p.group] == null || fl > set[p.group]) set[p.group] = fl;
      }
    });
    return set;
  }
  function drawOrder(W, list, actor, clock){
    var inside = actor ? insideGroups(W, actor) : {}, items = [], n = 0;
    list.forEach(function(p){
      if(actor && p.group && inside[p.group] != null && (p.isRoof || floorOf(p) > inside[p.group])) return; // верхні поверхи й дах сховано
      var it = item(W, p, n++, clock), lw = lineWorld(W, p);
      if(!lw){ items.push(it); return; }
      // Розріз на 2 частини: дві частини одного розміщення, кожна зі своїм фіксованим y (від персонажів не залежить).
      // Це «обгортки» (читають усі поля p); клієнт малює пікселі частини через GameCore.partImage(W, p, img).
      var ys = S.linePartYs(W.tiles[p.tileId].sortLine, lw);
      for(var k = 0; k < 2; k++) items.push({ p:S.partWrap(p, k), cls:it.cls, level:it.level, li:it.li, y:ys[k], n:it.n });
    });
    if(actor) items.push({ p:ACTOR, cls:S.CLS.STAND, level:actor.level, li:1e9, y:actor.y, n:n });
    S.sortItems(items);
    return items.map(function(it){ return it.p; });
  }

  // ---------- прозорість верхніх поверхів, коли персонаж ЗА будинком ----------
  // Персонаж «за групою»: серед тайлів ПІСЛЯ нього в порядку малювання є тайл цієї групи, що перекриває його рамку
  // (підлоги його рівня й нижче не рахуються). Групи, у яких він стоїть УСЕРЕДИНІ, сюди не потрапляють — там діє «сховати верх».
  // Тоді обʼєкти цієї групи ВИЩОГО за персонажа рівня й дах стають прозорими (FADE_ALPHA); решта лишається як є.
  var FADE_ALPHA = 0.8, FADE_MS = 180, ACTOR_HALF_W = 24, ACTOR_H = 64; // рамка персонажа: ±24 по X, 64 вгору від ніг (як у «Перегляді»); actor.hw / actor.h — свої
  // order — результат drawOrder(W, list, actor). Повертає { назваГрупи: true } для груп, ЗА якими стоїть персонаж.
  function fadeGroups(W, order, actor, clock){
    var out = {}, inside = insideGroups(W, actor), seen = false;
    var hw = actor.hw || ACTOR_HALF_W, h = actor.h || ACTOR_H;
    for(var i = 0; i < order.length; i++){
      var p = order[i];
      if(p === ACTOR){ seen = true; continue; }
      if(!seen || !p.group || out[p.group] || inside[p.group] != null) continue;
      if(placementClass(W, p) === S.CLS.FLOOR && levelOf(W, p) <= actor.level) continue;
      var t = W.tiles[p.tileId], b = box(W, p, t ? frameIndex(t, p, clock) : 0);
      if(b.x0 >= actor.x + hw || b.x1 <= actor.x - hw || b.y0 >= actor.y || b.y1 <= actor.y - h) continue;
      out[p.group] = true;
    }
    return out;
  }
  // Цільова прозорість розміщення: FADE_ALPHA — якщо його група в fade і воно вище рівня персонажа (або дах), інакше 1
  function fadeAlpha(W, p, fade, actor){
    return (p.group && fade && fade[p.group] && (p.isRoof || levelOf(W, p) > actor.level)) ? FADE_ALPHA : 1;
  }
  // Плавний перехід: кроком dtMs наближає поточну прозорість cur до цільової target за FADE_MS на повний діапазон
  function fadeStep(cur, target, dtMs){
    var st = (1 - FADE_ALPHA) * dtMs / FADE_MS;
    return cur < target ? Math.min(target, cur + st) : Math.max(target, cur - st);
  }

  // ---------- колізії ----------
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
  // Колізія кадру анімації (двері) у координатах клітинки (площина землі): точка → (x,y) розміщення + прив'язка, з поворотом/масштабом
  function frameCollWorld(W, c, p, tile, fi){
    var fr = tile.frames[fi], sz = W.size[p.tileId], ih = sz && sz.h;
    if(!fr || !ih) return null;
    var ox = fr.x + fr.w * fr.pivotX, oy = ih * fr.pivotY;
    var ga = anchor(W, tile, fr), ax = p.x + ga.x, ay = p.y + ga.y;
    var sxS = p.scaleX || 1, syS = p.scaleY || 1, skew = p.skewX || 0, fx = p.flipX ? -1 : 1, fy = p.flipY ? -1 : 1;
    var rot = (p.rotation || 0) * Math.PI / 180, cs = Math.cos(rot), sn = Math.sin(rot);
    function T(x, y){
      var ux = (x - ox) * sxS, uy = (y - oy) * syS; ux += skew * uy; ux *= fx; uy *= fy;
      return { x: Math.round(ax + ux*cs - uy*sn), y: Math.round(ay + ux*sn + uy*cs) };
    }
    var out;
    if(c.shape === 'circle'){ var cc = T(c.x, c.y); out = { shape:'circle', x:cc.x, y:cc.y, r:Math.max(1, Math.round(c.r * (Math.abs(sxS) + Math.abs(syS)) / 2)) }; }
    else if(c.shape === 'poly'){ out = { shape:'poly', pts:c.pts.map(function(q){ return T(q.x, q.y); }) }; }
    else if(!rot && !skew){ var a = T(c.x0, c.y0), b = T(c.x1, c.y1); out = { shape:'rect', x0:Math.min(a.x,b.x), y0:Math.min(a.y,b.y), x1:Math.max(a.x,b.x), y1:Math.max(a.y,b.y) }; }
    else out = { shape:'poly', pts:[ T(c.x0,c.y0), T(c.x1,c.y0), T(c.x1,c.y1), T(c.x0,c.y1) ] };
    if(c.type && c.type !== 'solid') out.type = c.type;
    return out;
  }
  // Суцільні колізії рівня level. frameIndexOf(p) — поточний кадр анімації розміщення (за замовчуванням: фіксований animFrame або 0).
  function colliders(W, level, frameIndexOf){
    var out = [];
    W.collisions.forEach(function(s){ if((s.type || 'solid') !== 'solid') return; if((s.level || 0) !== level) return; out.push(s); });
    W.placements.forEach(function(p){
      var tile = W.tiles[p.tileId];
      if(!tile || !Array.isArray(tile.frames) || p.isRoof || levelOf(W, p) !== level) return;
      var fi = frameIndexOf ? frameIndexOf(p) : frameIndex(tile, p); if(!tile.frames[fi]) fi = 0;
      var f = tile.frames[fi]; if(!f || !f.collisions) return;
      f.collisions.forEach(function(c){ var w = frameCollWorld(W, c, p, tile, fi); if(w && (w.type || 'solid') === 'solid') out.push(w); });
    });
    return out;
  }
  function blockedAt(cols, x, y){
    for(var k = 0; k < FOOT.length; k++) for(var i = 0; i < cols.length; i++) if(shapeHas(cols[i], x + FOOT[k][0], y + FOOT[k][1])) return true;
    return false;
  }
  // Рух персонажа st={x,y,level,zone} до (tx,ty): кроки ~2px від поточної позиції; упирається й ковзає вздовж колізії.
  // Якщо вже стоїть усередині колізії — вільно виходить.
  function moveTo(st, cols, tx, ty){
    if(!cols.length || blockedAt(cols, st.x, st.y)){ st.x = tx; st.y = ty; return st; }
    var px = st.x, py = st.y, dx = tx - px, dy = ty - py;
    var n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 2)), sx = dx / n, sy = dy / n;
    for(var i = 0; i < n; i++){
      var nx = px + sx, ny = py + sy;
      if(!blockedAt(cols, Math.round(nx), Math.round(ny))){ px = nx; py = ny; }
      else if(sx && !blockedAt(cols, Math.round(nx), Math.round(py))){ px = nx; }
      else if(sy && !blockedAt(cols, Math.round(px), Math.round(ny))){ py = ny; }
    }
    st.x = Math.round(px); st.y = Math.round(py);
    return st;
  }

  // ---------- переходи між рівнями (колізії типу floorTransition) ----------
  // Зона має рівень (level) і «веде на» (toLevel). Щойно персонаж рівня зони заходить у неї — його рівень стає toLevel.
  // Жодних пар і перевірок напрямку. Страховка від «пінг-понгу» на зонах, що накладаються: після переходу (st.zone = зона, що
  // спрацювала; st.zoneFrom = попередній рівень) зона, яка веде ЗВІДКИ він щойно прийшов (toLevel = zoneFrom), мовчить,
  // поки персонаж не вийде з УСІХ зон переходу. Далі по ланцюгу зон (1->2, 2->3) — вільно.
  function updateLevelByZones(W, st){
    var zs = W.collisions.filter(function(z){ return z.type === 'floorTransition' && z.toLevel != null; });
    if(!zs.length){ st.zone = null; return st; }
    if(st.zone){
      var inside = false;
      for(var k = 0; k < zs.length; k++) if(shapeHas(zs[k], st.x, st.y)){ inside = true; break; }
      if(!inside) st.zone = null;
    }
    for(var i = 0; i < zs.length; i++){
      var z = zs[i];
      if((z.level || 0) !== st.level || z.toLevel === st.level || !shapeHas(z, st.x, st.y)) continue;
      if(st.zone && z.toLevel === st.zoneFrom) continue;
      st.zoneFrom = st.level; st.level = z.toLevel; st.zone = z.id;
      return st;
    }
    return st;
  }
  // Один крок гри: рух + перехід рівня. Повертає st.
  function step(W, st, tx, ty, frameIndexOf){
    moveTo(st, colliders(W, st.level, frameIndexOf), tx, ty);
    return updateLevelByZones(W, st);
  }
  // Де малювати персонажа (ноги) на екрані: просто його y (висот поверхів немає — кожен рівень живе в координатах, де його видно)
  function actorScreenY(W, st){ return st.y; }

  var api = {
    ACTOR: ACTOR, FOOT: FOOT, makeWorld: makeWorld, setImageSize: setImageSize,
    floorOf: floorOf, levelOf: levelOf, frameIndex: frameIndex,
    diamondVertices: diamondVertices, pointOnDiamond: pointOnDiamond, tilePivot: tilePivot, anchor: anchor,
    box: box, officialBox: officialBox, drawParams: drawParams,
    tileClass: tileClass, placementClass: placementClass, isGround: isGround,
    sortY: sortY, lineWorld: lineWorld, partImage: partImage, insideGroups: insideGroups, drawOrder: drawOrder,
    fadeGroups: fadeGroups, fadeAlpha: fadeAlpha, fadeStep: fadeStep, FADE_ALPHA: FADE_ALPHA, FADE_MS: FADE_MS,
    pointInPoly: pointInPoly, shapeHas: shapeHas, frameCollWorld: frameCollWorld, colliders: colliders, blockedAt: blockedAt,
    moveTo: moveTo, updateLevelByZones: updateLevelByZones, step: step, actorScreenY: actorScreenY
  };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.GameCore = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
