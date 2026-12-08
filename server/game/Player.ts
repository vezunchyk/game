// ============================================================================
// server/game/Player.ts
// Один гравець у світі. Тут ТІЛЬКИ дані; логіка руху — в Movement.ts (і в core/movement.js).
// ============================================================================
import { Dir } from "../../shared/constants.js";

export class Player {
  /** Позиція ніг у координатах КЛІТИНКИ (площина землі, без підйому поверху). Змінює ТІЛЬКИ сервер. */
  x: number;
  y: number;
  /** Поверх гравця (1, 2, 3...). Колізії перевіряються лише по ньому; міняє його core/movement.js через зони переходів. */
  floor = 1;
  /** Зона переходу між поверхами, у якій гравець стоїть (стан для core/movement.js), або null. */
  zone: string | null = null;
  dir: number = Dir.S;
  moving = false;

  /** Останній намір від клієнта (вже очищений від сміття). Це СТАН, не команда. */
  inputX = 0;
  inputY = 0;
  /** Коли прийшов останній input (для автоматичної зупинки, якщо зв'язок пропав). */
  inputAt = 0;

  constructor(
    public readonly id: number,
    public readonly nick: string,
    x: number,
    y: number,
  ) {
    this.x = x;
    this.y = y;
  }
}
