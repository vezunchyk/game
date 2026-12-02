// Колізія дверей з кадрів картинки. Двері = тайл з двох кадрів однакового розміру: кадр 1 — закриті, кадр 2 — відчинені.
// Для кожного кадру беремо НИЗ видимого силуету (там, де стулка стоїть на землі) і робимо з нього смугу заввишки T позаду лінії
// основи (як у стін). Пусте місце картинки колізії не дає. Сама висота стулки теж не важить: ноги не можуть врізатись у те, що вгорі.

/** Спрощення ламаної (Рамер-Дуглас-Пекер): прибирає зайві точки на прямих ділянках. */
function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
  let maxD = -1, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / len;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= eps) return [pts[0], pts[pts.length - 1]];
  const left = simplify(pts.slice(0, idx + 1), eps), right = simplify(pts.slice(idx), eps);
  return [...left.slice(0, -1), ...right];
}

/**
 * Багатокутник колізії одного кадру дверей у СВІТОВИХ координатах, або null, якщо кадр порожній.
 *   png        — результат decodePng (весь лист кадрів), frameW — ширина одного кадру, frame — 0 (закриті) або 1 (відчинені)
 *   x0, y0     — лівий верхній кут кадру у світі (вже з урахуванням віддзеркалення), flipX/flipY — розміщення віддзеркалене
 *   T          — товщина смуги (px)
 */
export function doorFramePoly(png, frameW, frame, x0, y0, flipX, flipY, T = 6, alphaMin = 64, eps = 0.8) {
  if (!png) return null;
  const { w, h, bpp, px } = png, stride = w * bpp;
  const line = [];
  for (let u = 0; u < frameW; u++) {
    const x = frame * frameW + u;
    if (x >= w) break;
    let bottom = -1;
    for (let y = h - 1; y >= 0; y--) if (px[y * stride + x * bpp + bpp - 1] >= alphaMin) { bottom = y + 1; break; }
    if (bottom >= 0) line.push([u + 0.5, bottom]);
  }
  if (line.length < 2) return null;
  const world = simplify(line, eps)
    .map(([u, v]) => [x0 + (flipX ? frameW - u : u), y0 + (flipY ? h - v : v)])
    .sort((a, b) => a[0] - b[0]);
  const back = world.slice().reverse().map(([x, y]) => [x, y - T]);
  return [...world, ...back].map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
}

/** Центр багатокутника (середнє вершин) — точка, відносно якої міряємо «гравець поряд з дверима». */
export function polyCenter(pts) {
  return [pts.reduce((s, q) => s + q[0], 0) / pts.length, pts.reduce((s, q) => s + q[1], 0) / pts.length];
}
