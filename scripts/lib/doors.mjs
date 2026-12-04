// Двері: колізія й pivot беруться З РЕДАКТОРА (tile.frames[i]).
// Кожен кадр має свій pivot (pivotX/pivotY — частка розміру кадру) і свої багатокутники колізії.
// Точки колізії лежать у ПІКСЕЛЯХ ТЕКСТУРИ (collTex: 1) — у координатах усього листа кадрів.
// Світова точка = якір + (піксель - x кадру - pivotX * ширина кадру, піксель - pivotY * висота).
export function frameWorldPolys(f, h, ax, ay, flipX, flipY, pv = { x: 0.5, y: 0.5 }) {
  const px = f.pivotX ?? pv.x, py = f.pivotY ?? pv.y; // кадр без власного pivot бере pivot за замовчуванням
  const out = [];
  for (const c of f.collisions || []) {
    if (c.shape !== "poly" || !Array.isArray(c.pts) || c.pts.length < 3) continue;
    const pts = c.pts.map((q) => {
      let wx = ax + (q.x - f.x - px * f.w), wy = ay + (q.y - py * h);
      if (flipX) wx = 2 * ax - wx; // віддзеркалення навколо якоря, як при малюванні
      if (flipY) wy = 2 * ay - wy;
      return [Math.round(wx * 10) / 10, Math.round(wy * 10) / 10];
    });
    out.push(pts);
  }
  return out;
}
// Точка для кнопки «двері поряд»: середина НИЖНЬОГО краю колізії (там, де двері стоять на землі) — по ній міряється відстань,
// а по вертикалі вона вдвічі суворіша (ізометрія), тож центр усього багатокутника (вище за ноги) давав би замалий радіус.
export const doorCenter = (pts) => {
  const [a, b] = [...pts].sort((p, q) => q[1] - p[1]);
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};
