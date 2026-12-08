// ============================================================================
// server/game/Collision.ts
// Запитання «чи можна стояти в цій точці». Усю геометрію (еліпс ніг, багатокутники, кадри дверей) рахує core/movement.js;
// тут лише межі світу й поточний стан дверей.
// ============================================================================
import { TWMove, type CoreCollision } from "../../shared/core.js";
import type { Door, GameMap } from "../map/MapLoader.js";

/** Колізії, що діють на поверсі зараз: суцільні + кадри дверей у їхньому поточному стані. */
export function collidersOn(map: GameMap, floor: number): CoreCollision[] {
  return TWMove.colliders(map.index, floor, map.frameOf);
}

/** Чи потрапляють «ноги» у (x, y) хоч в одну з фігур (еліпс ніг — із ядра). */
export function footInShapes(shapes: CoreCollision[], x: number, y: number): boolean {
  return shapes.length > 0 && TWMove.blockedAt(shapes, x, y);
}

/** Двері блокують «ноги» своїм поточним кадром (закриті — кадр 1, відчинені — кадр 2). */
export function doorBlocksFoot(d: Door, x: number, y: number): boolean {
  return footInShapes(d.isOpen ? d.open : d.closed, x, y);
}

/** Чи вийшла точка за межі світу. */
export function outOfBounds(map: GameMap, x: number, y: number): boolean {
  const b = map.bounds;
  return x < b.minX || x > b.maxX || y < b.minY || y > b.maxY;
}

/** true — в цій точці на цьому поверсі стояти НЕ можна (колізія поверху floor, двері в поточному стані або вихід за межі світу). */
export function isBlocked(map: GameMap, x: number, y: number, floor = 1): boolean {
  return outOfBounds(map, x, y) || TWMove.blockedAt(collidersOn(map, floor), x, y);
}
