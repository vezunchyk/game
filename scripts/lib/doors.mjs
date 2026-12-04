// Двері: колізія й pivot беруться З РЕДАКТОРА (tile.frames[i]).
// Кожен кадр має свій pivot (pivotX/pivotY — частка розміру кадру) і свої форми колізії:
//   {shape:"poly", pts:[{x,y}]}  |  {shape:"rect", x0,y0,x1,y1}  |  {shape:"circle", x,y,r}   (+ type; не "solid" — не перешкода)
// Точки колізії лежать у ПІКСЕЛЯХ ТЕКСТУРИ (collTex: 1) — у координатах усього листа кадрів.
// Світова точка = якір + (піксель - x кадру - pivotX * ширина кадру, піксель - pivotY * висота).

const CIRCLE_SEGMENTS = 16;

/** Форма редактора -> список точок [[x, y], ...] у тих самих координатах (піксель листа). null — форма не годиться. */
export function shapeToPts(c) {
  if (!c || (c.type && c.type !== "solid")) return null; // тригери й інші несуцільні форми — не перешкода
  if (c.shape === "poly") {
    return Array.isArray(c.pts) && c.pts.length >= 3 ? c.pts.map((q) => [q.x, q.y]) : null;
  }
  if (c.shape === "rect") {
    if (![c.x0, c.y0, c.x1, c.y1].every(Number.isFinite)) return null;
    return [[c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1]];
  }
  if (c.shape === "circle") {
    if (![c.x, c.y, c.r].every(Number.isFinite) || c.r <= 0) return null;
    return Array.from({ length: CIRCLE_SEGMENTS }, (_, i) => {
      const a = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
      return [c.x + Math.cos(a) * c.r, c.y + Math.sin(a) * c.r];
    });
  }
  return null;
}

/** Усі суцільні форми кадру -> багатокутники у світових координатах (у порядку, як у редакторі). */
export function frameWorldPolys(f, h, ax, ay, flipX, flipY, pv = { x: 0.5, y: 0.5 }) {
  const px = f.pivotX ?? pv.x, py = f.pivotY ?? pv.y; // кадр без власного pivot бере pivot за замовчуванням
  const out = [];
  for (const c of f.collisions || []) {
    const raw = shapeToPts(c);
    if (!raw) continue;
    out.push(raw.map(([qx, qy]) => {
      let wx = ax + (qx - f.x - px * f.w), wy = ay + (qy - py * h);
      if (flipX) wx = 2 * ax - wx; // віддзеркалення навколо якоря, як при малюванні
      if (flipY) wy = 2 * ay - wy;
      return [Math.round(wx * 10) / 10, Math.round(wy * 10) / 10];
    }));
  }
  return out;
}

// Точка для кнопки «двері поряд»: середина НИЖНЬОГО краю колізії (там, де двері стоять на землі) — по ній міряється відстань,
// а по вертикалі вона вдвічі суворіша (ізометрія), тож центр усього багатокутника (вище за ноги) давав би замалий радіус.
// Приймає один багатокутник [[x, y], ...] або список багатокутників.
export const doorCenter = (polys) => {
  const pts = Array.isArray(polys[0]?.[0]) ? polys.flat() : polys;
  const sorted = [...pts].sort((p, q) => q[1] - p[1]);
  const a = sorted[0]; // найнижча вершина
  const b = sorted.find((q) => Math.abs(q[0] - a[0]) > 0.5) ?? sorted[1] ?? a; // найнижча з іншим x — другий кінець лінії основи
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};
