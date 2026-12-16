// ============================================================================
// client/input/Joystick.ts
// Віртуальний джойстик для телефону (як у PUBG).
//  - Коло стоїть на місці (лівий нижній кут, див. CSS .joy-base). Натиснув НА коло — нахил рахується від його центру,
//    тож рухатись можна одразу, не посуваючи палець.
//  - Натиснув деінде в зоні — коло переїжджає під палець (плаваючий режим), нахил від точки дотику. Відпустив — коло вертається.
//  - Відстежується ОДИН палець (pointerId). Щоб джойстик не «залипав»: палець запам'ятовується лише після успішного захоплення
//    вказівника; новий дотик забирає джойстик у «завислого» пальця; скидання при втраті захоплення, blur і згортанні вкладки.
// ============================================================================

/** У скільки радіусів кола від центру дотик вважається «на колі» (з запасом на товстий палець). */
const ON_BASE_RADII = 1.5;

export class Joystick {
  /** Поточний нахил, довжина 0..1. */
  x = 0;
  y = 0;
  active = false;

  private pointerId: number | null = null;
  private originX = 0;
  private originY = 0;

  private base: HTMLElement;
  private knob: HTMLElement;

  /** На скільки px треба відтягнути до максимуму = радіус кола (розмір кола задає CSS). */
  private get radius(): number { return Math.max(1, this.base.offsetWidth / 2); }

  constructor(private zone: HTMLElement) {
    this.base = zone.querySelector(".joy-base") as HTMLElement;
    this.knob = zone.querySelector(".joy-knob") as HTMLElement;
    zone.addEventListener("pointerdown", (e) => this.down(e));
    zone.addEventListener("pointermove", (e) => this.move(e));
    zone.addEventListener("pointerup", (e) => this.up(e));
    zone.addEventListener("pointercancel", (e) => this.up(e));
    zone.addEventListener("lostpointercapture", (e) => this.up(e));
    zone.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("blur", () => this.reset());
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.reset(); });
  }

  private down(e: PointerEvent): void {
    if (this.pointerId !== null) {
      // Уже тримаємо палець. Якщо він ще справді на екрані — другий палець ігноруємо, інакше це «завислий» лок: забираємо джойстик.
      if (this.zone.hasPointerCapture(this.pointerId)) return;
      this.reset();
    }
    try { this.zone.setPointerCapture(e.pointerId); } catch { return; } // палець уже зник — не займаємо джойстик
    this.pointerId = e.pointerId;
    this.active = true;

    const zr = this.zone.getBoundingClientRect();
    const px = e.clientX - zr.left, py = e.clientY - zr.top;
    // Домашній центр кола (коло зараз на місці: після відпускання inline-позицію скинуто).
    const br = this.base.getBoundingClientRect();
    const homeX = br.left + br.width / 2 - zr.left, homeY = br.top + br.height / 2 - zr.top;
    if (Math.hypot(px - homeX, py - homeY) <= this.radius * ON_BASE_RADII) {
      this.originX = homeX; this.originY = homeY; // на колі: кола не рухаємо
    } else {
      this.originX = px; this.originY = py; // деінде в зоні: коло під палець
      this.base.style.left = `${px}px`;
      this.base.style.top = `${py}px`;
    }
    this.base.style.opacity = "1";
    this.move(e);
  }

  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    const r = this.zone.getBoundingClientRect();
    const radius = this.radius;
    let dx = e.clientX - r.left - this.originX;
    let dy = e.clientY - r.top - this.originY;
    const len = Math.hypot(dx, dy);
    if (len > radius) { dx = (dx / len) * radius; dy = (dy / len) * radius; }
    this.x = dx / radius;
    this.y = dy / radius;
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointerId) return;
    this.reset();
  }

  /** Відпустили / втратили палець: у нейтраль, коло на місце. */
  private reset(): void {
    this.pointerId = null;
    this.active = false;
    this.x = 0;
    this.y = 0;
    this.knob.style.transform = "translate(0,0)";
    this.base.style.left = "";
    this.base.style.top = "";
    this.base.style.opacity = "";
  }
}
