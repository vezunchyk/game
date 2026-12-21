/* js/sort.js — ЄДИНЕ правило порядку малювання. Без DOM і без залежностей від редактора:
   цей самий файл підключає гра, тож карта малюється однаково в редакторі й у грі.

   Об'єкт для сортування (item): { cls, level, y, li, n }
     level — РІВЕНЬ ШАРУ, на якому лежить об'єкт (число, може бути від'ємним; задається в налаштуваннях шару).
             Вищий рівень завжди малюється НАД нижчим, що б там не було з тегами та y.
     cls   — клас з тега: ПІДЛОГА / ТІНЬ / (без тега) СТОЯЧИЙ / БАЛКА (над об'єктами)
     y     — лінія сортування = Y точки привʼязки (pivot) на карті
     li    — позиція шару в списку шарів (лише для рівності)
     n     — номер у масиві розміщень (лише для рівності: хто пізніше поставлений, той зверху)

   Правило (єдине, без винятків, групи й поверхи групи на порядок НЕ впливають):
     рівень -> клас (тег) -> y -> позиція шару -> номер.
   Поверх групи (будинку) потрібен тільки для ховання верхніх поверхів і дахів та для переходів. */
(function(root){
  var CLS = { FLOOR:0, SHADOW:1, STAND:2, OVER:3 };

  function norm(v){ return typeof v === 'string' ? v.trim().toLowerCase() : ''; }

  // Тег (на розміщенні, тайлі чи папці) -> клас. -1 = тегу немає.
  function classFromTag(v){
    v = norm(v);
    if(v === 'підлога' || v === 'floor') return CLS.FLOOR;
    if(v === 'тінь' || v === 'shadow') return CLS.SHADOW;
    if(v === 'балка' || v === 'над гравцем' || v === 'over') return CLS.OVER;
    return -1;
  }

  // Рівень шару: число (може бути від'ємним). Шар без рівня = 0.
  function layerLevel(l){ return (l && typeof l.level === 'number' && isFinite(l.level)) ? l.level : 0; }

  function compare(a, b){
    return (a.level - b.level) || (a.cls - b.cls) || (a.y - b.y) || (a.li - b.li) || (a.n - b.n);
  }
  function sortItems(items){ return items.sort(compare); }

  // ---- Розріз на 2 частини (2 точки сортування) ------------------------------------------------
  // Тайл з увімкненим розрізом (tile.sortLine) малюється ДВОМА частинами однієї картинки; кожна частина — окремий елемент
  // сортування зі СВОЇМ фіксованим y (файл текстури не різаний, маска будується під час малювання):
  //   { on, ax, ay, bx, by }  — точки сортування A і B (частки зображення 0..1, як pivotX/Y; можуть виходити за 0..1).
  //                             Ліва за x точка — для лівої частини (part 0), права — для правої (part 1).
  //   { step, sx, sy, sd }    — необовʼязковий «крок» розрізу: вертикаль униз від точки S і діагональ 2:1 угору від неї
  //                             (sd 'l' — вгору-вліво, 'r' — вгору-вправо). Без кроку розріз = вертикаль посередині між A і B.
  // Частини не залежать від персонажів, тож порядок можна кешувати, а гравців може бути скільки завгодно.
  // g — геометрія малювання розміщення: { pcx, pcy (pivot у світі), bw, bh (розмір у світі), pvx, pvy (pivot, частки),
  //   rot (радіани), flipX, flipY, skewX } — ті самі числа, якими render()/GameCore.drawParams малюють картинку.
  function lineNum(v){ return typeof v === 'number' && isFinite(v); }
  function lineActive(tile){ var l = tile && tile.sortLine; return !!(l && l.on && lineNum(l.ax) && lineNum(l.ay) && lineNum(l.bx) && lineNum(l.by)); }
  function lineStepped(l){ return !!(l && l.step && lineNum(l.sx) && lineNum(l.sy) && (l.sd === 'l' || l.sd === 'r')); }
  // Якій частині (0 — ліва, 1 — права) належить піксель (px, py) кадру шириною fw і висотою ih
  function linePartOf(l, fw, ih, px, py){
    var cx = px + 0.5, cy = py + 0.5;
    if(!lineStepped(l)){ return cx < Math.round((l.ax + l.bx) / 2 * fw) ? 0 : 1; }
    var Sx = Math.round(l.sx * fw), Sy = Math.round(l.sy * ih), yd;
    if(l.sd === 'l'){
      if(cx >= Sx) return 1;
      if(cy >= Sy) return 0;
      yd = Sy + 0.5 * (cx - Sx);               // діагональ 2:1 угору-вліво від S
      return cy < yd ? 0 : 1;
    }
    if(cx <= Sx) return 0;
    if(cy >= Sy) return 1;
    yd = Sy - 0.5 * (cx - Sx);                 // діагональ 2:1 угору-вправо від S
    return cy < yd ? 1 : 0;
  }
  // Лінія розрізу для показу в редакторі: список точок [частка x, частка y] (вертикаль або вертикаль + діагональ до краю кадру)
  function lineCutPath(l, fw, ih){
    if(!lineStepped(l)){ var cx = (l.ax + l.bx) / 2; return [[cx, 0], [cx, 1]]; }
    var Sx = l.sx * fw, Sy = l.sy * ih, xe = l.sd === 'l' ? 0 : fw, ye = Sy - 0.5 * Math.abs(xe - Sx);
    if(ye < 0){ ye = 0; xe = l.sd === 'l' ? Sx - 2 * Sy : Sx + 2 * Sy; }
    return [[xe / fw, ye / ih], [l.sx, l.sy], [l.sx, 1]];
  }
  function linePointWorld(g, fx, fy){
    var lx = (fx - g.pvx) * g.bw, ly = (fy - g.pvy) * g.bh;
    lx = lx + (g.skewX || 0) * ly;                    // skew, потім віддзеркалення, потім поворот — як у render()
    if(g.flipX) lx = -lx; if(g.flipY) ly = -ly;
    var c = Math.cos(g.rot || 0), s = Math.sin(g.rot || 0);
    return { x: g.pcx + c * lx - s * ly, y: g.pcy + s * lx + c * ly };
  }
  function lineWorld(line, g){
    var a = linePointWorld(g, line.ax, line.ay), b = linePointWorld(g, line.bx, line.by);
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  }
  function lineMidY(w){ return (w.ay + w.by) / 2; }       // для вибору/порівняння «цілого» розміщення
  // y сортування двох частин: [ліва, права] — висоти лівої й правої за x точок A/B (світові координати w = lineWorld)
  function linePartYs(line, w){ return line.ax <= line.bx ? [w.ay, w.by] : [w.by, w.ay]; }
  // Обгортка «частина k розміщення p»: читає всі поля розміщення (прототип), додає sortPart; кешується, щоб не плодити обʼєкти щокадру
  var partWraps = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function partWrap(p, k){
    var a = partWraps && partWraps.get(p);
    if(!a){ a = [0, 1].map(function(i){ var w = Object.create(p); w.sortPart = i; return w; }); if(partWraps) partWraps.set(p, a); }
    return a[k];
  }
  // Картинка-частина: копія зображення, де лишились тільки пікселі частини k (кеш за зображенням і параметрами розрізу).
  // Для анімованого тайла маска повторюється в кожному кадрі смуги. Не вдалось прочитати пікселі -> лише part 0 з цілою картинкою.
  var partCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function partImage(tile, img, k){
    var l = tile && tile.sortLine;
    if(!img || !lineActive(tile)) return img;
    var nat = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    if(!nat || !ih || typeof document === 'undefined') return k === 0 ? img : null;
    var fw = Math.floor(tile.animFrames > 1 ? nat / tile.animFrames : nat);
    var sig = [nat, ih, fw, l.ax, l.bx, lineStepped(l) ? [l.sx, l.sy, l.sd].join(',') : '-'].join('|');
    var e = partCache && partCache.get(img);
    if(!e || e.sig !== sig){
      e = { sig: sig, c: null };
      try{
        var c = document.createElement('canvas'); c.width = nat; c.height = ih;
        var cx = c.getContext('2d'); cx.drawImage(img, 0, 0);
        var src = cx.getImageData(0, 0, nat, ih), outs = [cx.createImageData(nat, ih), cx.createImageData(nat, ih)];
        for(var y = 0; y < ih; y++){
          for(var x = 0; x < nat; x++){
            var o = (y * nat + x) * 4, part = linePartOf(l, fw, ih, x % fw, y), d = outs[part].data;
            d[o] = src.data[o]; d[o + 1] = src.data[o + 1]; d[o + 2] = src.data[o + 2]; d[o + 3] = src.data[o + 3];
          }
        }
        e.c = outs.map(function(id){ var cc = document.createElement('canvas'); cc.width = nat; cc.height = ih; cc.getContext('2d').putImageData(id, 0, 0); return cc; });
      }catch(err){ e.c = null; }
      if(partCache) partCache.set(img, e);
    }
    return e.c ? e.c[k] : (k === 0 ? img : null);
  }


  // ---- Рівень тіні = рівень ПОВЕРХНІ, на яку вона падає ------------------------------------------
  // Тінь не мусить лежати на шарі того, хто її кидає: вона належить підлозі під нею. Тоді тінь вулиці (рівень 0) завжди
  // під персонажем на вулиці, навіть якщо будинок чи дерево стоять на вищому рівні, а в кімнату (вищий рівень) вона не заходить.
  // floors: [{ cx, cy, hw, hh, level }] — ромби розміщень класу ПІДЛОГА (центр, піврозміри, рівень їхнього шару).
  var FLOOR_CELL = 128;
  function floorKey(cx, cy){ return (cx + 32768) * 65536 + (cy + 32768); }
  function floorIndex(floors){
    var cells = new Map();
    floors.forEach(function(f){
      var x0 = Math.floor((f.cx - f.hw) / FLOOR_CELL), x1 = Math.floor((f.cx + f.hw) / FLOOR_CELL);
      var y0 = Math.floor((f.cy - f.hh) / FLOOR_CELL), y1 = Math.floor((f.cy + f.hh) / FLOOR_CELL);
      for(var x = x0; x <= x1; x++) for(var y = y0; y <= y1; y++){
        var k = floorKey(x, y), a = cells.get(k);
        if(a) a.push(f); else cells.set(k, [f]);
      }
    });
    return { cells: cells, n: floors.length };
  }
  // Найвищий рівень підлоги ≤ maxLevel під точкою (x, y); null — підлоги там немає (тоді лишається рівень шару об'єкта).
  // Підлоги ВИЩЕ за об'єкт не враховуються: тінь не падає вгору (на верхній поверх чи дах над об'єктом).
  // skip(f) — необовʼязково: підлога, яку не враховувати (наприклад, підлога групи, якій належить сама тінь).
  function surfaceLevelAt(idx, x, y, maxLevel, skip){
    if(!idx || !idx.n) return null;
    var a = idx.cells.get(floorKey(Math.floor(x / FLOOR_CELL), Math.floor(y / FLOOR_CELL)));
    if(!a) return null;
    var best = null, skipped = false;
    for(var i = 0; i < a.length; i++){
      var f = a[i];
      if(f.level > maxLevel) continue;
      var inside = Math.abs(x - f.cx) / f.hw + Math.abs(y - f.cy) / f.hh <= 1;
      if(skip && skip(f)){ if(inside) skipped = true; continue; }
      if(best !== null && f.level <= best) continue;
      if(inside) best = f.level;
    }
    // Точка лежить лише на пропущеній (своїй) підлозі й іншої поверхні немає: тінь іде на рівень землі (0), під цю підлогу.
    return (best === null && skipped) ? 0 : best;
  }

  var api = { CLS: CLS, classFromTag: classFromTag, layerLevel: layerLevel, compare: compare, sortItems: sortItems,
              lineNum: lineNum, lineActive: lineActive, lineStepped: lineStepped, linePartOf: linePartOf, lineCutPath: lineCutPath,
              linePointWorld: linePointWorld, lineWorld: lineWorld, lineMidY: lineMidY, linePartYs: linePartYs,
              partWrap: partWrap, partImage: partImage,
              floorIndex: floorIndex, surfaceLevelAt: surfaceLevelAt };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SortRules = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
