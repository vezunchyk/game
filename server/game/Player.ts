// ============================================================================
// server/game/Player.ts
// Один гравець у світі. Тут ТІЛЬКИ дані; логіка руху — в Movement.ts.
// ============================================================================
import { Dir, SPAWN_LEVEL } from "../../shared/constants.js";

export class Player {
  /** Позиція ніг у світових (екранних) координатах. Змінює ТІЛЬКИ сервер. */
  x: number;
  y: number;
  /** Рівень гравця (рівень шару редактора). Колізії перевіряються лише по ньому; за ним же він малюється. */
  level = SPAWN_LEVEL;
  /** id зони переходу СВОГО рівня, в якій гравець зараз (або був минулого тіка), або null — як st.zone у редакторі. */
  zone: string | null = null;
  /** Остання позиція, де гравець стояв ВІЛЬНО (на рівні goodLevel): сюди відкидаємо, якщо він застряг у колізії. */
  goodX: number;
  goodY: number;
  goodLevel = SPAWN_LEVEL;
  /** Скільки тіків поспіль гравець тисне на джойстик, але стоїть на місці (для виштовхування з "кишені"). */
  pinTicks = 0;
  dir: number = Dir.S;
  moving = false;

  /** Останній намір від клієнта (вже очищений від сміття). Це СТАН, не команда. */
  inputX = 0;
  inputY = 0;
  /** Коли прийшов останній input (для автоматичної зупинки, якщо зв'язок пропав). */
  inputAt = 0;

  /** Коли розірвалось з'єднання (мс, Date.now()); null — гравець на зв'язку. Поки триває пауза (config.reconnectGraceMs), гравець стоїть у світі. */
  disconnectedAt: number | null = null;

  constructor(
    public readonly id: number,
    public readonly nick: string,
    x: number,
    y: number,
  ) {
    this.x = x;
    this.y = y;
    this.goodX = x;
    this.goodY = y;
  }
}
