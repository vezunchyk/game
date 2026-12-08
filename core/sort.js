/* js/sort.js — ЄДИНЕ правило порядку малювання. Без DOM і без залежностей від редактора:
   цей самий файл підключає гра, тож карта малюється однаково в редакторі й у грі.

   Об'єкт для сортування (item): { cls, group, floor, y, z, n }
     cls   — клас з тега: ПІДЛОГА / ТІНЬ / (без тега) СТОЯЧИЙ / НАД ГРАВЦЕМ (балка)
     group — група (будинок) або null. Поверх мають лише тайли з групою.
     floor — поверх у групі (дах = 1000). Для тайла без групи не використовується.
     y     — лінія сортування = Y точки привʼязки (pivot) на карті
     z, n  — рівність: z, потім номер розміщення

   Правила:
     1. Без групи: тег, потім y.            (земля під усім, «балка» над усім, решта за y)
     2. Тайл групи проти тайлів ПОЗА його групою (і інших груп): лише y. Його тег і поверх тут не діють.
     3. Тайли однієї групи між собою: поверх, потім тег, потім y.
   Щоб правила 2 і 3 не давали «кола», сортуємо в два кроки: спершу все за правилами 1-2, потім тайли
   кожної групи міняються місцями ЛИШЕ між своїми позиціями в цьому списку, за правилом 3. */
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

  // Крок 1: загальний порядок. Тайл групи для всіх, хто поза групою, — звичайний стоячий (лише y).
  function globalCompare(a, b){
    var ca = a.group ? CLS.STAND : a.cls, cb = b.group ? CLS.STAND : b.cls;
    return (ca - cb) || (a.y - b.y) || (a.z - b.z) || (a.n - b.n);
  }
  // Крок 2: порядок усередині групи — поверх, тег, y.
  function groupCompare(a, b){
    return (a.floor - b.floor) || (a.cls - b.cls) || (a.y - b.y) || (a.z - b.z) || (a.n - b.n);
  }
  // Порівняння двох об'єктів (для вибору верхнього під пальцем тощо)
  function compare(a, b){ return (a.group && a.group === b.group) ? groupCompare(a, b) : globalCompare(a, b); }

  function sortItems(items){
    items.sort(globalCompare);
    var slots = new Map();
    items.forEach(function(it, i){ if(it.group){ var l = slots.get(it.group); if(!l) slots.set(it.group, l = []); l.push(i); } });
    slots.forEach(function(idx){
      var members = idx.map(function(i){ return items[i]; }).sort(groupCompare);
      idx.forEach(function(i, k){ items[i] = members[k]; });
    });
    return items;
  }

  // Підйом поверху вгору (px): H*(floor-1). Те саме рахує гра при малюванні.
  function liftY(floor, H){ var f = Math.max(1, Math.floor(floor || 1)); return (H > 0 ? H : 64) * (f - 1); }

  var api = { liftY: liftY, CLS: CLS, classFromTag: classFromTag, compare: compare, sortItems: sortItems };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SortRules = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
