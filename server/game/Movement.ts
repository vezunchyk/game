// ============================================================================
// server/game/Movement.ts
// Рух гравця. Сервер вирішує, КУДИ гравець хоче піти (швидкість, нормалізація вектора, таймаут input),
// а ЯК він туди дійде — стіни, ковзання, двері, сходи — вирішує ядро (core/movement.js, TWMove.step): те саме, що в «Перегляді» редактора.
//
// Захист від "подвійної швидкості":
//  1. Вектор наміру ОДИН на гравця (новий input перезаписує старий, а не додається).
//  2. Рух робиться РІВНО ОДИН раз за тік з фіксованим кроком TICK_DT.
//  3. Вектор нормалізується (довжина <= 1), тож діагональ не швидша за пряму.
//  4. Швидкість однакова НА ЕКРАНІ в усіх напрямках.
// ============================================================================
import { INPUT_DEADZONE, PLAYER_SPEED, TICK_DT } from "../../shared/constants.js";
import { TWMove, type MoveState } from "../../shared/core.js";
import type { GameMap } from "../map/MapLoader.js";
import { outOfBounds } from "./Collision.js";
import type { Player } from "./Player.js";

/** Напрямок (0..7) з екранного вектора. */
export function dirFromVector(dx: number, dy: number): number {
  // atan2(dx, dy): S=0, E=pi/2, N=pi, W=-pi/2. Ділимо на 45° і округлюємо.
  const sector = Math.round(Math.atan2(dx, dy) / (Math.PI / 4));
  return ((sector % 8) + 8) % 8;
}

/** Очищає вхідний вектор: скінченні числа, довжина не більше 1, мертва зона. */
export function sanitizeInput(dx: unknown, dy: unknown): { x: number; y: number } {
  let x = typeof dx === "number" && Number.isFinite(dx) ? dx : 0;
  let y = typeof dy === "number" && Number.isFinite(dy) ? dy : 0;
  const len = Math.hypot(x, y);
  if (len < INPUT_DEADZONE) return { x: 0, y: 0 };
  if (len > 1) { x /= len; y /= len; } // головне: більше 1 ніколи не буває
  return { x, y };
}

/** Один тік руху одного гравця. */
export function stepPlayer(player: Player, map: GameMap, now: number, inputTimeoutMs: number): void {
  // Якщо давно немає input — вважаємо, що джойстик відпущено.
  if (now - player.inputAt > inputTimeoutMs) {
    player.inputX = 0;
    player.inputY = 0;
  }
  const len = Math.hypot(player.inputX, player.inputY);
  if (len === 0) {
    player.moving = false;
    return;
  }

  // Напрямок на екрані (одиничний) і сила натиску (0..1)
  const ux = player.inputX / len;
  const uy = player.inputY / len;
  const screenSpeed = PLAYER_SPEED * Math.min(len, 1);
  const tx = player.x + ux * screenSpeed * TICK_DT;
  const ty = player.y + uy * screenSpeed * TICK_DT;

  // Колізії, двері, сходи — ядро. Воно змінює st (позицію, поверх, зону).
  const st: MoveState = { x: player.x, y: player.y, floor: player.floor, zone: player.zone };
  TWMove.step(map.index, st, tx, ty, { frameOf: map.frameOf });

  // Вільний шлях ядро округлює до пікселя. Слабкий нахил джойстика дає крок менший за піксель по одній осі —
  // щоб він не губився, при вільному русі лишаємо точну (дробову) ціль; при зіткненні беремо те, що вирішило ядро.
  const free = Math.abs(st.x - tx) <= 0.5 && Math.abs(st.y - ty) <= 0.5;
  let nx = free ? tx : st.x, ny = free ? ty : st.y;
  // Межі світу: ядро їх не знає.
  const b = map.bounds;
  if (outOfBounds(map, nx, ny)) { nx = Math.min(b.maxX, Math.max(b.minX, nx)); ny = Math.min(b.maxY, Math.max(b.minY, ny)); }

  const moved = nx !== player.x || ny !== player.y;
  player.x = nx; player.y = ny; player.floor = st.floor; player.zone = st.zone;
  player.moving = moved;
  // Напрямок беремо з бажаного руху (щоб персонаж повертався до стіни, а не завмирав)
  player.dir = dirFromVector(ux, uy);
}
