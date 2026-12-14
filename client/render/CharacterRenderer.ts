// ============================================================================
// client/render/CharacterRenderer.ts
// Малює персонажів зі спрайт-листа spritesheet.png (кадр 48x64, 6 кадрів, 5 рядів).
// Напрямок і "іде/стоїть" визначає СЕРВЕР; тут лише вибір потрібного кадру.
// ============================================================================
import { Dir, SPRITE_FRAMES, SPRITE_H, SPRITE_W } from "../../shared/constants.js";
import type { PlayerState } from "../../shared/protocol.js";

/**
 * Який рядок спрайт-листа і чи віддзеркалювати — для кожного з 8 напрямків.
 * Припущення: у листі персонаж у рядках 1, 3, 4 дивиться ВПРАВО.
 * Якщо в грі бокові напрямки переплутані — міняємо `flip` ТУТ, в одному місці.
 *  рядок 0 — до нас (S), 1 — 3/4 спереду, 2 — спиною (N), 3 — 3/4 ззаду, 4 — збоку
 */
const DIR_SPRITE: Record<number, { row: number; flip: boolean }> = {
  [Dir.S]: { row: 0, flip: false },
  [Dir.SE]: { row: 1, flip: false },
  [Dir.E]: { row: 4, flip: false },
  [Dir.NE]: { row: 3, flip: false },
  [Dir.N]: { row: 2, flip: false },
  [Dir.NW]: { row: 3, flip: true },
  [Dir.W]: { row: 4, flip: true },
  [Dir.SW]: { row: 1, flip: true },
};

const WALK_FPS = 10;
/**
 * Скільки пікселів кадру знизу «зайве» відносно ніг (щоб ноги стояли саме в точці гравця).
 * У поточному спрайт-листі низ підошв — на 62-му рядку з 64 (кадр 0..63), тож підошва на 2 px вище краю кадру:
 * dy = y - SPRITE_H + FEET_OFFSET ставить низ підошви на y-2, як і раніше. Змінюєш лист — перевір це число.
 */
const FEET_OFFSET = 0;

export class CharacterRenderer {
  private sheet = new Image();
  private ready = false;
  private nicks = new Map<string, { cv: HTMLCanvasElement; baseline: number }>();

  /** Не зависає, якщо лист не завантажився: тоді персонаж просто без спрайта (тінь і нік лишаються). */
  load(): Promise<void> {
    return new Promise((resolve) => {
      this.sheet.onload = () => { this.ready = true; resolve(); };
      this.sheet.onerror = () => { console.warn("spritesheet.png не завантажився"); resolve(); };
      this.sheet.src = "/assets/spritesheet.png";
    });
  }

  /**
   * Нік малюється в малу картинку (k внутрішніх px на світовий px), тож шрифт 8*k px. Готовий текст з обводкою кешується
   * (strokeText + fillText щокадру для кожного гравця — дорогі на телефоні).
   */
  private nickBitmap(nick: string, isMe: boolean, k: number): { cv: HTMLCanvasElement; baseline: number } {
    const key = `${k}|${isMe ? 1 : 0}|${nick}`;
    const hit = this.nicks.get(key);
    if (hit) return hit;
    if (this.nicks.size > 300) this.nicks.clear();
    const fontPx = 8 * k, lw = 2 * k;
    const font = `${fontPx}px monospace`;
    const probe = document.createElement("canvas").getContext("2d")!;
    probe.font = font;
    const w = Math.ceil(probe.measureText(nick).width) + 2 * lw + 2;
    const baseline = Math.ceil(fontPx) + lw;
    const h = baseline + Math.ceil(fontPx * 0.35) + lw;
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    const c = cv.getContext("2d")!;
    c.font = font; c.textAlign = "center";
    c.strokeStyle = "rgba(0,0,0,0.8)"; c.lineWidth = lw;
    c.strokeText(nick, w / 2, baseline);
    c.fillStyle = isMe ? "#b8e986" : "#e8e8e8";
    c.fillText(nick, w / 2, baseline);
    const out = { cv, baseline };
    this.nicks.set(key, out);
    return out;
  }

  /**
   * Малює персонажа в малу картинку (ctx уже має масштаб k). Координати p.x/p.y вже округлені до 1/k (див. Frame.ts):
   * тінь, спрайт і нік прив'язані до ОДНІЄЇ точки, тож мікрозсувів нема, а рух у k разів плавніший, ніж по цілих пікселях.
   */
  draw(ctx: CanvasRenderingContext2D, p: PlayerState, now: number, isMe: boolean, k: number): void {
    const spr = DIR_SPRITE[p.dir] ?? DIR_SPRITE[Dir.S]!;
    const frame = p.mv ? Math.floor((now / 1000) * WALK_FPS) % SPRITE_FRAMES : 0;
    const dx = p.x - SPRITE_W / 2;
    const dy = p.y - SPRITE_H + FEET_OFFSET;

    // Тінь під ногами
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, 9, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    if (this.ready) {
      if (spr.flip) {
        ctx.save();
        ctx.translate(dx + SPRITE_W, dy);
        ctx.scale(-1, 1);
        ctx.drawImage(this.sheet, frame * SPRITE_W, spr.row * SPRITE_H, SPRITE_W, SPRITE_H, 0, 0, SPRITE_W, SPRITE_H);
        ctx.restore();
      } else {
        ctx.drawImage(this.sheet, frame * SPRITE_W, spr.row * SPRITE_H, SPRITE_W, SPRITE_H, dx, dy, SPRITE_W, SPRITE_H);
      }
    }

    // Нік над головою (готова картинка; позиція — по сітці 1/k, без розмиття)
    const nb = this.nickBitmap(p.nick, isMe, k);
    const nx = Math.round((p.x - nb.cv.width / (2 * k)) * k) / k;
    const ny = Math.round((dy - 2 - nb.baseline / k) * k) / k;
    ctx.drawImage(nb.cv, nx, ny, nb.cv.width / k, nb.cv.height / k);
  }
}
