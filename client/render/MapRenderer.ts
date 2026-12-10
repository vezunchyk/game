// ============================================================================
// client/render/MapRenderer.ts
// Малює карту з TileWeaver рівно так, як «Перегляд» редактора.
//
// Порядок малювання — ОДНЕ правило з редактора (shared/sort.js):
//   рівень шару -> клас (тег: підлога < тінь < без тега < балка) -> y якоря -> позиція шару -> номер
// Збірка (scripts/build-map.mjs) уже віддає розміщення в цьому порядку, тут нічого не пересортовується.
// Персонаж — звичайний стоячий елемент свого рівня з y ніг; при повній рівності малюється ПІСЛЯ тайлів.
// Поверх групи (будинку) на порядок НЕ впливає: лише ховає верхні поверхи й дах, коли я в будинку
// (ноги в ромбі тайла «підлога» цієї групи на МОЄМУ рівні) — як GameCore.insideGroups у редакторі.
// Геометрія кадру — як GameCore.box / drawParams: лівий верхній кут = якір + зсув кадру, округлений Math.round.
// ============================================================================
import { SortRules } from "../../shared/rules.js";

/** Як швидко верх будинку зникає/з'являється (за секунду, 0..1). */
const FADE_PER_SEC = 5;
/** Запас навколо ромба підлоги (світові px), як у редакторі (GameCore.insideGroups). */
const INSIDE_PAD_X = 8;
const INSIDE_PAD_Y = 4;
/** Поверх групи для даху (вищий за будь-який поверх), як GameCore.floorOf. */
const ROOF_KEY = 1000;

/** Кадр тайла: [sx, sw, ox, oy] — звідки брати кадр у картинці і зсув лівого верхнього кута від якоря. */
type Frame = [number, number, number, number];

interface TileInfo {
  h: number;
  fr: Frame[];
  /** Кадрів анімації (GameCore.frameIndex). */
  n: number;
  ms: number;
  loop: number;
}

/** [tileId, ax, ay, flags(1=flipX, 2=flipY, 4=дах), level, cls, gf(поверх групи, дах=1000), building(0 = немає), door(0 = немає), af(фіксований кадр, -1 = немає)] */
export type Placement = [string, number, number, number, number, number, number, number, number, number];

export interface BuildingInfo {
  name: string;
  /** Ромби підлоги за поверхом групи: [центр x, центр y, півширина, піввисота, рівень]. */
  floors: Record<string, [number, number, number, number, number][]>;
}

/** Двері на карті: id (id розміщення з редактора), рівень і центр (для кнопки «двері поряд»). */
export interface DoorInfo { id: string; level: number; cx: number; cy: number; }

export interface MapFile {
  format?: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  tiles: Record<string, TileInfo>;
  buildings?: BuildingInfo[];
  doors?: DoorInfo[];
  placements: Placement[];
}

export interface View { left: number; top: number; right: number; bottom: number; }

/** Один готовий до малювання тайл. */
interface Item {
  img: HTMLImageElement;
  t: TileInfo;
  /** Якір (точка прив'язки); ay — лінія сортування. */
  ax: number; ay: number;
  flipX: boolean; flipY: boolean;
  level: number; cls: number;
  /** Поверх групи (ROOF_KEY — дах): разом з building визначає, коли тайл гасне. */
  gf: number;
  building: Building | null;
  /** Номер дверей (з 1), 0 — не двері. Кадр дверей = їхній стан (0 — закриті, 1 — відчинені). */
  door: number;
  /** Фіксований кадр, -1 — немає. */
  af: number;
  /** Рамка кадру 1 (для відсікання за екраном), з запасом на ширші кадри. */
  x0: number; y0: number; x1: number; y1: number;
}

interface Building {
  name: string;
  floors: Map<number, [number, number, number, number, number][]>;
  /** Поточна прозорість за поверхом групи (ROOF_KEY — дах). */
  alpha: Map<number, number>;
}

/** Хто в кадрі: персонаж (ноги) і його рівень. */
export interface Actor {
  x: number; y: number;
  level: number;
  draw: () => void;
}

/** Глядач (моя камера): ноги і мій рівень. */
export interface Viewer { x: number; y: number; level: number; }

const STAND = SortRules.CLS.STAND;

export class MapRenderer {
  bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private items: Item[] = [];
  private buildings: Building[] = [];
  private doors: DoorInfo[] = [];
  private doorOpen: boolean[] = [];
  private lastFadeTime = 0;

  async load(): Promise<void> {
    const map = (await (await fetch("/assets/map.json", { cache: "no-store" })).json()) as MapFile;
    if (map.format !== 9) {
      // Клієнт і карта з різних версій — малювати нічого, інакше вийде «каша».
      const msg = "Версії не збігаються: map.json старий (format " + map.format + "), а клієнт новий. Онови всю гру з одного архіву.";
      const d = document.createElement("div");
      d.style.cssText = "position:fixed;inset:0;z-index:99;background:#300;color:#fff;padding:24px;font:18px sans-serif";
      d.textContent = msg;
      document.body.appendChild(d);
      throw new Error(msg);
    }
    const imgs = new Map<string, HTMLImageElement>();
    await Promise.all(
      Object.keys(map.tiles).map(
        (id) => new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => resolve();
          img.onerror = () => resolve();
          img.src = `/assets/tiles/${id}.png`;
          imgs.set(id, img);
        }),
      ),
    );
    this.build(map, imgs);
  }

  /** Будує список малювання з даних карти (окремо від завантаження — щоб перевіряти в тестах без браузера). */
  build(map: MapFile, imgs: Map<string, HTMLImageElement>): void {
    this.bounds = map.bounds;
    this.doors = map.doors ?? [];
    this.doorOpen = this.doors.map(() => false);
    this.buildings = (map.buildings ?? []).map((b) => ({
      name: b.name,
      floors: new Map(Object.entries(b.floors).map(([n, d]): [number, [number, number, number, number, number][]] => [Number(n), d])),
      alpha: new Map<number, number>(),
    }));
    this.items = map.placements.map((p) => {
      const t = map.tiles[p[0]]!;
      const building = p[7] ? (this.buildings[p[7] - 1] ?? null) : null;
      if (building) building.alpha.set(p[6], 1);
      // Рамка для відсікання: усі кадри (у дверей вони різні).
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const f of t.fr) {
        x0 = Math.min(x0, p[1] + f[2]); y0 = Math.min(y0, p[2] + f[3]);
        x1 = Math.max(x1, p[1] + f[2] + f[1]); y1 = Math.max(y1, p[2] + f[3] + t.h);
      }
      return {
        img: imgs.get(p[0])!, t, ax: p[1], ay: p[2],
        flipX: (p[3] & 1) !== 0, flipY: (p[3] & 2) !== 0,
        level: p[4], cls: p[5], gf: p[6], building, door: p[8], af: p[9],
        x0: x0 - 1, y0: y0 - 1, x1: x1 + 1, y1: y1 + 1,
      };
    });
  }

  /** Сервер прислав список ВІДЧИНЕНИХ дверей (id): решта зачинені. */
  setDoors(openIds: string[]): void {
    const open = new Set(openIds);
    this.doorOpen = this.doors.map((d) => open.has(d.id));
  }

  /** Найближчі двері на рівні level, до яких можна дотягнутись (відстань до центру; по вертикалі вдвічі менше — ізометрія). */
  nearestDoor(x: number, y: number, level: number, reach: number): { id: string; open: boolean } | null {
    let best: { id: string; open: boolean } | null = null, bestD = reach + 1;
    this.doors.forEach((d, i) => {
      if (d.level !== level) return;
      const dist = Math.hypot(x - d.cx, (y - d.cy) * 2);
      if (dist <= reach && dist < bestD) { bestD = dist; best = { id: d.id, open: this.doorOpen[i] === true }; }
    });
    return best;
  }

  /**
   * Місце персонажа в готовому списку: після останнього тайла з ключем (рівень, клас, y) <= (рівень персонажа, «без тега», y ніг).
   * Те саме, що SortRules.compare з персонажем як останнім елементом (li/n більші за будь-який тайл).
   */
  slotOf(level: number, y: number): number {
    let lo = 0, hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1, it = this.items[mid]!;
      const c = (it.level - level) || (it.cls - STAND) || (it.ay - y);
      if (c <= 0) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /** Кадр: тайли в готовому порядку, персонажі вставлені на свої місця. Прозорість — за будинком. */
  draw(ctx: CanvasRenderingContext2D, v: View, now: number, viewer: Viewer, actors: Actor[]): void {
    this.fade(viewer, now);
    // Кілька персонажів на одному місці — за (рівень, y), як у редакторі після всіх тайлів.
    const slots = actors.map((a) => ({ a, at: this.slotOf(a.level, a.y) }))
      .sort((p, q) => p.at - q.at || p.a.level - q.a.level || p.a.y - q.a.y);
    let j = 0;
    for (let i = 0; i < this.items.length; i++) {
      while (j < slots.length && slots[j]!.at <= i) slots[j++]!.a.draw();
      this.drawItem(ctx, this.items[i]!, v, now);
    }
    while (j < slots.length) slots[j++]!.a.draw();
  }

  /** ?debug: якорі (лінія сортування) і рівень кожного тайла в кадрі. */
  drawDebug(ctx: CanvasRenderingContext2D, v: View): void {
    ctx.font = "6px monospace";
    for (const it of this.items) {
      if (it.ax < v.left || it.ax > v.right || it.ay < v.top || it.ay > v.bottom) continue;
      if (this.alphaOf(it) <= 0.01) continue;
      ctx.fillStyle = "rgba(255,230,0,0.95)";
      ctx.fillRect(it.ax - 1, it.ay - 1, 3, 3);
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillText(String(it.level), it.ax + 2, it.ay + 2);
    }
  }

  /** Прозорість тайла: лише тайли будинку (з групою), і лише ті, що вище за мій поверх групи, або дах. */
  private alphaOf(it: Item): number {
    return it.building ? (it.building.alpha.get(it.gf) ?? 1) : 1;
  }

  /** Плавно змінює прозорість будинків: ноги в ромбі підлоги будинку на моєму рівні — поверхи вище за цей і дах гаснуть. */
  private fade(viewer: Viewer, now: number): void {
    const dt = this.lastFadeTime ? Math.min(0.1, (now - this.lastFadeTime) / 1000) : 0;
    this.lastFadeTime = now;
    const step = (cur: number, target: number) => cur + Math.sign(target - cur) * Math.min(Math.abs(target - cur), FADE_PER_SEC * dt);
    for (const b of this.buildings) {
      let inside = -1; // поверх групи під ногами (найвищий, як у редакторі); -1 — я не в цьому будинку
      for (const [gf, list] of b.floors) {
        if (gf === ROOF_KEY || gf <= inside) continue;
        if (list.some(([cx, cy, hw, hh, lv]) => lv === viewer.level &&
          Math.abs(viewer.x - cx) / (hw + INSIDE_PAD_X) + Math.abs(viewer.y - cy) / (hh + INSIDE_PAD_Y) <= 1)) inside = gf;
      }
      for (const [key, cur] of b.alpha) b.alpha.set(key, step(cur, inside >= 0 && key > inside ? 0 : 1));
    }
  }

  /** Поточний кадр — як GameCore.frameIndex: фіксований кадр головніший; двері — за станом; інакше цикл або кадр 0. */
  private frameOf(it: Item, now: number): number {
    const t = it.t;
    let f = 0;
    if (it.door) f = this.doorOpen[it.door - 1] ? 1 : 0;
    else if (t.n >= 2 && it.af >= 0) f = Math.min(t.n - 1, it.af);
    else if (t.n >= 2 && t.loop) f = Math.floor(now / t.ms) % t.n;
    return Math.max(0, Math.min(t.fr.length - 1, f));
  }

  private drawItem(ctx: CanvasRenderingContext2D, it: Item, v: View, now: number): void {
    const alpha = this.alphaOf(it);
    if (alpha <= 0.01) return;
    if (it.x0 >= v.right || it.x1 <= v.left || it.y0 >= v.bottom || it.y1 <= v.top) return;
    const [sx, sw, ox, oy] = it.t.fr[this.frameOf(it, now)]!;
    const h = it.t.h;
    // Лівий верхній кут — Math.round, як у редакторі (GameCore.drawParams).
    const bx = Math.round(it.ax + ox), by = Math.round(it.ay + oy);
    if (alpha < 1) ctx.globalAlpha = alpha;
    if (it.flipX || it.flipY) {
      // Віддзеркалення навколо pivot (pcx = bx + ширина*pivotX), як у редакторі.
      ctx.save();
      ctx.translate(bx - ox, by - oy);
      ctx.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
      ctx.drawImage(it.img, sx, 0, sw, h, ox, oy, sw, h);
      ctx.restore();
    } else {
      ctx.drawImage(it.img, sx, 0, sw, h, bx, by, sw, h);
    }
    if (alpha < 1) ctx.globalAlpha = 1;
  }
}
