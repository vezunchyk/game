// ============================================================================
// client/render/ShadowLayer.ts
// Тіні не темнішають, коли накладаються одна на одну — рівно як редактор (shFlushRun у js/render.js) і GAME-SPEC.md.
//
// Тіні, що йдуть у порядку малювання ПІДРЯД, збираються в окремий шар: кожна наступна спершу стирає під собою вже намальовані
// (маска = усі непрозорі пікселі її картинки), потім малюється сама. Де тіні перекриваються, видно одну тінь, а не суму.
// Тіні з різною прозорістю малюються від світлішої до темнішої, тож темніша перемагає. Готовий шар лягає на карту одним
// малюванням, коли в порядку малювання з'являється перший не-тінь (або кадр закінчується).
// Окремо від MapRenderer, щоб перевіряти послідовність дій тестом без браузера.
// ============================================================================

/** Мінімум від полотна, потрібний шару (справжній canvas і підробка в тесті). */
export interface CanvasLike {
  width: number;
  height: number;
  getContext(kind: "2d", opts?: unknown): any;
}

/** Одна тінь у шарі: кадр картинки (sx, sw, sh) і куди його покласти у світових координатах. */
export interface ShadowEntry {
  img: any;
  sx: number; sw: number; sh: number;
  x: number; y: number;
  /** Прозорість тіні (shadowCfg.opacity): тіні малюються за зростанням, темніша перемагає. */
  op: number;
}

export class ShadowLayer {
  private run: ShadowEntry[] = [];
  private acc: CanvasLike | null = null;
  private masks = new WeakMap<object, CanvasLike>();

  constructor(private make: (w: number, h: number) => CanvasLike) {}

  /** Скільки тіней чекає на малювання. */
  get size(): number { return this.run.length; }

  add(e: ShadowEntry): void { this.run.push(e); }

  /** Маска картинки: будь-який непрозорий піксель стає повністю непрозорим (стирає під собою все, що було). */
  private maskOf(img: any): CanvasLike {
    let m = this.masks.get(img);
    if (m) return m;
    const w = img.naturalWidth ?? img.width, h = img.naturalHeight ?? img.height;
    m = this.make(w, h);
    const x = m.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0);
    const id = x.getImageData(0, 0, w, h), d = id.data;
    for (let i = 3; i < d.length; i += 4) d[i] = d[i]! > 0 ? 255 : 0;
    x.putImageData(id, 0, 0);
    this.masks.set(img, m);
    return m;
  }

  /** Малює зібрані тіні на dst (з її поточним перетворенням «світ -> піксель») і очищає шар. */
  flush(dst: CanvasRenderingContext2D): void {
    const run = this.run;
    if (!run.length) return;
    const cv = dst.canvas;
    if (!this.acc || this.acc.width !== cv.width || this.acc.height !== cv.height) this.acc = this.make(cv.width, cv.height);
    const acc = this.acc;
    const cx = acc.getContext("2d");
    const m = dst.getTransform();
    cx.imageSmoothingEnabled = false;
    cx.setTransform(m);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    // Від світлішої до темнішої; при рівній прозорості — у порядку малювання.
    run.map((e, i) => ({ e, i })).sort((a, b) => (a.e.op - b.e.op) || (a.i - b.i)).forEach(({ e }) => {
      cx.globalCompositeOperation = "destination-out";
      cx.drawImage(this.maskOf(e.img), e.sx, 0, e.sw, e.sh, e.x, e.y, e.sw, e.sh);
      cx.globalCompositeOperation = "source-over";
      cx.drawImage(e.img, e.sx, 0, e.sw, e.sh, e.x, e.y, e.sw, e.sh);
      // Межі в пікселях полотна (перетворення — лише масштаб і зсув).
      x0 = Math.min(x0, e.x * m.a + m.e); y0 = Math.min(y0, e.y * m.d + m.f);
      x1 = Math.max(x1, (e.x + e.sw) * m.a + m.e); y1 = Math.max(y1, (e.y + e.sh) * m.d + m.f);
    });
    run.length = 0;
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(acc.width, Math.ceil(x1)); y1 = Math.min(acc.height, Math.ceil(y1));
    cx.globalCompositeOperation = "source-over";
    cx.setTransform(1, 0, 0, 1, 0, 0);
    if (x1 > x0 && y1 > y0) {
      dst.save();
      dst.setTransform(1, 0, 0, 1, 0, 0);
      dst.drawImage(acc as unknown as CanvasImageSource, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      dst.restore();
      cx.clearRect(x0, y0, x1 - x0, y1 - y0);
    }
  }
}
