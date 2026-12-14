// ============================================================================
// client/render/Interpolation.ts
// Плавне відображення. Сервер шле знімки 20 раз/с; ми малюємо світ із затримкою ~100 мс і інтерполюємо між двома знімками.
// Це і є "клієнт тільки малює": ніякої власної фізики, лише згладжування того, що вирішив сервер.
//
// Час знімка беремо з НОМЕРА ТІКА сервера (tick * 50 мс), а не з моменту, коли пакет дійшов: мережа доставляє пакети нерівно
// (особливо мобільна), і якби ми вважали їх рівними, швидкість персонажа "гойдалась" би. Різницю годинників клієнта й сервера
// оцінюємо за НАЙШВИДШИМИ пакетами (мінімум за останні ~3 с) і підтягуємо до неї НЕ швидше ніж SLEW_MS мс за пакет:
// різкий стрибок оцінки одразу став би помітним ривком персонажа.
// ============================================================================
import { TICK_MS } from "../../shared/constants.js";
import type { MsgSnapshot, PlayerState } from "../../shared/protocol.js";

/** Скільки мс "позаду" серверного часу малюємо (2 тіки): запас на нерівну доставку. */
export const RENDER_DELAY_MS = 2 * TICK_MS;
const MAX_BUFFER = 40;
/** Скільки останніх пакетів дивимось, шукаючи найшвидший. */
const WINDOW = 60;
/** Перші пакети: оцінка ще груба, тут дозволяємо їй стрибати до мінімуму миттєво (екран ще не встиг "розігнатись"). */
const WARMUP = 20;
/** Далі оцінка зсувається не швидше ніж на стільки мс за пакет (~1% швидкості руху) — без помітних ривків. */
const SLEW_MS = 0.5;

interface Stamped { t: number; tick: number; players: Map<number, PlayerState>; }

export class Interpolation {
  private buf: Stamped[] = [];
  /** Оцінка "локальний час = серверний час + base" за найшвидшою доставкою (NaN — ще нема). */
  private base = NaN;
  private recent: number[] = [];
  private names = new Map<number, string>();

  /** Забути все (нове підключення / перезапуск сервера). */
  clear(): void {
    this.buf = [];
    this.base = NaN;
    this.recent = [];
    this.names.clear();
  }

  push(snap: MsgSnapshot, now: number = performance.now()): void {
    if (snap.n) for (const [id, nick] of snap.n) this.names.set(id, nick);
    const last = this.buf[this.buf.length - 1];
    if (last && snap.tick <= last.tick) {
      if (snap.tick === last.tick) return; // повтор
      this.buf = []; this.base = NaN; this.recent = []; // номер тіка пішов назад — сервер перезапустився: починаємо заново (ніки лишаються)
    }
    const t = snap.tick * TICK_MS;
    const off = now - t;
    this.recent.push(off);
    if (this.recent.length > WINDOW) this.recent.shift();
    const target = Math.min(...this.recent);
    if (Number.isNaN(this.base) || this.recent.length <= WARMUP) this.base = target;
    else this.base += Math.max(-SLEW_MS, Math.min(SLEW_MS, target - this.base));

    const players = new Map<number, PlayerState>();
    for (const w of snap.p) players.set(w[0], { id: w[0], nick: this.names.get(w[0]) ?? "", x: w[1], y: w[2], level: w[3], dir: w[4], mv: w[5] === 1 });

    // Сервер не шле знімок, поки нічого не змінилось: у прогалині стан був ТОЙ САМИЙ — тримаємо його до тіка перед цим знімком,
    // інакше персонаж "плив" би від старого місця до нового через усю прогалину.
    const prev = this.buf[this.buf.length - 1];
    if (prev && snap.tick - prev.tick > 1) this.buf.push({ t: (snap.tick - 1) * TICK_MS, tick: snap.tick - 1, players: prev.players });
    this.buf.push({ t, tick: snap.tick, players });
    if (this.buf.length > MAX_BUFFER) this.buf.splice(0, this.buf.length - MAX_BUFFER);
  }

  /** Стан усіх гравців на момент "зараз - затримка" (у серверному часі). */
  sample(now: number = performance.now()): PlayerState[] {
    const buf = this.buf;
    if (buf.length === 0) return [];
    const rt = now - this.base - RENDER_DELAY_MS;
    let i = 0;
    while (i < buf.length && buf[i]!.t < rt) i++;
    if (i === 0) return [...buf[0]!.players.values()];
    if (i >= buf.length) return [...buf[buf.length - 1]!.players.values()];
    const a = buf[i - 1]!, b = buf[i]!;
    const k = Math.min(1, Math.max(0, (rt - a.t) / (b.t - a.t)));
    const out: PlayerState[] = [];
    for (const [id, pb] of b.players) {
      const pa = a.players.get(id);
      if (!pa) { out.push(pb); continue; }
      out.push({ ...pb, x: pa.x + (pb.x - pa.x) * k, y: pa.y + (pb.y - pa.y) * k });
    }
    return out;
  }
}
