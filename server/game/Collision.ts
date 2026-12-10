// ============================================================================
// server/game/Collision.ts
// Перевірка: чи можна гравцю стояти в точці (x, y).
// "Ноги" персонажа — маленький еліпс (в ізометрії коло виглядає еліпсом).
// ============================================================================
import { FOOT_RADIUS_X, FOOT_RADIUS_Y } from "../../shared/constants.js";
import type { Door, GameMap, Poly } from "../map/MapLoader.js";

/** Чи лежить точка всередині багатокутника (алгоритм променя). */
export function pointInPoly(px: number, py: number, poly: Poly): boolean {
  if (px < poly.minX || px > poly.maxX || py < poly.minY || py > poly.maxY) return false;
  const p = poly.pts;
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i]!, yi = p[i + 1]!, xj = p[j]!, yj = p[j + 1]!;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 8 контрольних точок по краю "ніг" + центр. */
const FOOT_SAMPLES: [number, number][] = [
  [0, 0],
  [FOOT_RADIUS_X, 0], [-FOOT_RADIUS_X, 0],
  [0, FOOT_RADIUS_Y], [0, -FOOT_RADIUS_Y],
  [FOOT_RADIUS_X * 0.7, FOOT_RADIUS_Y * 0.7], [-FOOT_RADIUS_X * 0.7, FOOT_RADIUS_Y * 0.7],
  [FOOT_RADIUS_X * 0.7, -FOOT_RADIUS_Y * 0.7], [-FOOT_RADIUS_X * 0.7, -FOOT_RADIUS_Y * 0.7],
];

/** Чи потрапляють «ноги» персонажа, що стоїть у (x, y), у багатокутник. */
export function polyBlocksFoot(poly: Poly, x: number, y: number): boolean {
  if (x + FOOT_RADIUS_X < poly.minX || x - FOOT_RADIUS_X > poly.maxX) return false;
  if (y + FOOT_RADIUS_Y < poly.minY || y - FOOT_RADIUS_Y > poly.maxY) return false;
  for (const [dx, dy] of FOOT_SAMPLES) if (pointInPoly(x + dx, y + dy, poly)) return true;
  return false;
}

/** Чи потрапляють «ноги» у (x, y) хоч в один з багатокутників. */
export function footInPolys(polys: Poly[], x: number, y: number): boolean {
  for (const p of polys) if (polyBlocksFoot(p, x, y)) return true;
  return false;
}

/** Двері блокують «ноги» своїм поточним кадром (закриті — кадр 1, відчинені — кадр 2). */
export function doorBlocksFoot(d: Door, x: number, y: number): boolean {
  return footInPolys(d.isOpen ? d.open : d.closed, x, y);
}

/** true — в цій точці на цьому рівні стояти НЕ можна (перешкода рівня, двері в поточному стані, нема підлоги або вихід за межі світу). */
export function isBlocked(map: GameMap, x: number, y: number, level: number): boolean {
  const b = map.bounds;
  if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return true;
  if (!onFloorMask(map, level, x, y)) return true;
  for (const poly of map.byLevel.get(level) ?? []) {
    // Швидка відсічка по габариту (з запасом на розмір ніг)
    if (x + FOOT_RADIUS_X < poly.minX || x - FOOT_RADIUS_X > poly.maxX) continue;
    if (y + FOOT_RADIUS_Y < poly.minY || y - FOOT_RADIUS_Y > poly.maxY) continue;
    for (const [dx, dy] of FOOT_SAMPLES) {
      if (pointInPoly(x + dx, y + dy, poly)) return true;
    }
  }
  // Двері: діє колізія їхнього поточного кадру (закриті або відчинені).
  for (const d of map.doorsByLevel.get(level) ?? []) {
    if (doorBlocksFoot(d, x, y)) return true;
  }
  return false;
}

/** Запас маски підлоги (px): ноги можуть трохи виступати за видимий край плити. */
const MASK_PAD_X = 8;
const MASK_PAD_Y = 4;

/**
 * Чи є під точкою підлога рівня level. Маска діє лише на рівнях, де є плити поверхів групи 2+ (вулиця і 1-й поверх
 * її не мають — там скрізь можна, обмежують лише колізії). Зони переходу цього рівня та на цей рівень (сходи) — теж «підлога»: без другої не зійти вниз,
 * інакше, піднявшись сходами, гравець опинився б поза плитою.
 */
export function onFloorMask(map: GameMap, level: number, x: number, y: number): boolean {
  let any = false;
  for (const t of map.floorMask) {
    if (t.level !== level) continue;
    any = true;
    if (Math.abs(x - t.cx) / (t.hw + MASK_PAD_X) + Math.abs(y - t.cy) / (t.hh + MASK_PAD_Y) <= 1) return true;
  }
  if (!any) return true;
  for (const z of map.transitions) if ((z.level === level || z.toLevel === level) && pointInPoly(x, y, z)) return true;
  return false;
}
