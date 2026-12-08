/* core/geometry.js — геометрія тайлів: точка прив'язки, pivot, рамка малювання, підйом поверху.
   Без DOM і без залежностей від редактора. Це ті самі формули, що в js/geometry.js редактора
   (gridAnchorOffset, placementBBox, placementRenderBBox), але з явними параметрами замість глобальних project/img.

   grid  = { gridType: 'iso'|'isoPixel'|'isoAsym'|'top'|'side', cellSize }
   tile  = поля тайла з експорту редактора (pivotX, pivotY, anchor, edgeAnchorT, gridAnchor, ancDx, ancDy,
           animFrames, frames) + w, h — РОЗМІР КАРТИНКИ (усієї смуги кадрів), який дає той, хто викликає
           (в редакторі це img.naturalWidth/Height).
   p     = розміщення (x, y, scaleX, scaleY, group, floor, ...). */
(function(root){
  var SortRules = root.SortRules || (typeof require === 'function' ? require('./sort.js') : null);
  var ISO_ASYM_BASE = 64;

  // Вершини ромба клітинки відносно центру: [верх, право, низ, ліво].
  function diamondVertices(grid){
    if(grid.gridType === 'isoAsym'){
      var s = grid.cellSize / ISO_ASYM_BASE;
      return [ {x:0*s, y:-16*s}, {x:30*s, y:-1*s}, {x:-2*s, y:15*s}, {x:-32*s, y:0*s} ];
    }
    if(grid.gridType === 'iso' || grid.gridType === 'isoPixel'){
      var hw = grid.cellSize / 2, hh = grid.cellSize / 4;
      return [ {x:0,y:-hh}, {x:hw,y:0}, {x:0,y:hh}, {x:-hw,y:0} ];
    }
    var cs = grid.cellSize;
    return [ {x:0,y:-cs/2}, {x:cs/2,y:0}, {x:0,y:cs/2}, {x:-cs/2,y:0} ];
  }

  // Точка на периметрі ромба, t у [0,1): 0 верх, .25 право, .5 низ, .75 ліво; округлена до цілого пікселя.
  function pointOnDiamond(grid, t){
    var verts = diamondVertices(grid);
    t = ((t % 1) + 1) % 1;
    var seg = t * 4, i0 = Math.floor(seg) % 4, i1 = (i0 + 1) % 4, f = seg - Math.floor(seg);
    var a = verts[i0], b = verts[i1];
    return { x: Math.round(a.x + (b.x - a.x) * f), y: Math.round(a.y + (b.y - a.y) * f) };
  }

  // Базова точка прив'язки: edgeAnchorT, інакше старий gridAnchor, інакше центр.
  function baseAnchor(grid, tile){
    if(!tile) return { x:0, y:0 };
    if(typeof tile.edgeAnchorT === 'number') return pointOnDiamond(grid, tile.edgeAnchorT);
    var anchor = tile.gridAnchor;
    if(!anchor || anchor === 'center') return { x:0, y:0 };
    var verts = diamondVertices(grid);
    var idx = { top:0, right:1, bottom:2, left:3 }[anchor];
    if(idx === undefined) return { x:0, y:0 };
    return { x: Math.round(verts[idx].x), y: Math.round(verts[idx].y) };
  }
  // Повна точка прив'язки = базова + зсув тайла (ancDx, ancDy), який дає маркер pivot на карті.
  function anchor(grid, tile){
    var o = baseAnchor(grid, tile);
    if(tile && (tile.ancDx || tile.ancDy)) return { x:o.x + (tile.ancDx || 0), y:o.y + (tile.ancDy || 0) };
    return o;
  }

  function tilePivot(tile){
    if(tile && tile.pivotX != null && tile.pivotY != null) return { x:tile.pivotX, y:tile.pivotY };
    if(tile && tile.anchor === 'bottom') return { x:0.5, y:1 };
    return { x:0.5, y:0.5 };
  }
  function hasVariableFrames(tile){ return !!(tile && Array.isArray(tile.frames) && tile.frames.length > 1); }
  function frameAt(tile, idx){
    if(!tile || !tile.frames || !tile.frames.length) return null;
    return tile.frames[Math.max(0, Math.min(tile.frames.length - 1, idx))];
  }

  // Підйом поверху (px) для розміщення: лише тайли з групою мають поверх.
  function lift(p, floorH){ return p.group ? SortRules.liftY(p.floor, floorH) : 0; }

  // Рамка, у якій тайл МАЛЮЄТЬСЯ (вже піднята на свій поверх). frameIdx — кадр дверей/анімації змінної ширини
  // (без нього береться перший кадр — «офіційний» розмір). Формула анкера однакова для всіх кадрів.
  function bbox(grid, tile, p, floorH, frameIdx){
    var iw = (tile && tile.w) || 64, ih = (tile && tile.h) || 64, pv, variable = hasVariableFrames(tile);
    if(variable){
      var f = frameIdx == null ? tile.frames[0] : frameAt(tile, frameIdx);
      iw = f.w; pv = { x:f.pivotX, y:f.pivotY };
    } else {
      if(tile && tile.animFrames > 1) iw = iw / tile.animFrames;
      pv = tilePivot(tile);
    }
    var w = iw * (p.scaleX == null ? 1 : p.scaleX), h = ih * (p.scaleY == null ? 1 : p.scaleY);
    var ga = anchor(grid, tile);
    var ax = p.x + ga.x, ay = p.y + ga.y - lift(p, floorH);
    var x0 = ax - w * pv.x, y0 = ay - h * pv.y;
    return { x0:x0, y0:y0, x1:x0 + w, y1:y0 + h, w:w, h:h, pv:pv, ax:ax, ay:ay };
  }

  // Лінія сортування = Y точки прив'язки в координатах клітинки (БЕЗ підйому поверху).
  function sortLine(grid, tile, p){ return p.y + anchor(grid, tile).y; }

  var api = { diamondVertices:diamondVertices, pointOnDiamond:pointOnDiamond, baseAnchor:baseAnchor, anchor:anchor,
              tilePivot:tilePivot, hasVariableFrames:hasVariableFrames, frameAt:frameAt, lift:lift, bbox:bbox, sortLine:sortLine };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TWGeometry = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
