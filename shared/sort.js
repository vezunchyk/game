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

  var api = { CLS: CLS, classFromTag: classFromTag, layerLevel: layerLevel, compare: compare, sortItems: sortItems };
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SortRules = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
