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
import { ShadowLayer } from "./ShadowLayer.js";

/** Як швидко верх будинку зникає/з'являється (за секунду, 0..1). */
const FADE_PER_SEC = 5;
/** Запас навколо ромба підлоги (світові px), як у редакторі (GameCore.insideGroups). */
const INSIDE_PAD_X = 8;
const INSIDE_PAD_Y = 4;
/** Поверх групи для даху (вищий за будь-який поверх), як GameCore.floorOf. */
const ROOF_KEY = 1000;
/** Персонаж ЗА будинком: верхні поверхи й дах стають напівпрозорими — як GameCore.fadeGroups / fadeAlpha / fadeStep. */
const BEHIND_ALPHA = 0.8; // як GameCore.FADE_ALPHA у редакторі
const BEHIND_MS = 180;
/** Рамка персонажа для цієї перевірки: ±24 по X, 64 вгору від ніг (GameCore.ACTOR_HALF_W / ACTOR_H). */
const ACTOR_HALF_W = 24;
const ACTOR_H = 64;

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

/** [tileId, ax, ay, flags(1=flipX, 2=flipY, 4=дах), level, cls, gf(поверх групи, дах=1000), building(0 = немає), door(0 = немає), af(фіксований кадр, -1 = немає),
 *  tb(позиція шару*1e6 + номер — рівність ключів), ays(лише двері: лінія сортування кожного кадру), sortY, sop(лише тінь, прапорець 8: прозорість 0..1)]
 *  flags: 1=flipX, 2=flipY, 4=дах, 8=тінь (малюється в шарі тіней: не темнішає, де накладається). */
export type Placement = [string, number, number, number, number, number, number, number, number, number, number?, (number[] | 0)?, (number | null)?, number?];

export interface BuildingInfo {
  name: string;
  /** Ромби підлоги за поверхом групи: [центр x, центр y, півширина, піввисота, рівень]. */
  floors: Record<string, [number, number, number, number, number][]>;
}

/** Двері на карті: id (id розміщення з редактора), рівень і центр (для кнопки «двері поряд»). */
export interface DoorInfo { id: string; level: number; cx: number; cy: number; }

export interface MapFile {
  format?: number;
  /** Хеш карти: тайли вантажаться з ?v=<хеш> і кешуються назавжди; нова карта = новий хеш. */
  v?: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  tiles: Record<string, TileInfo>;
  buildings?: BuildingInfo[];
  doors?: DoorInfo[];
  placements: Placement[];
}

export interface View { left: number; top: number; right: number; bottom: number; }

const isActor = (e: Item | Actor): e is Actor => (e as Actor).draw !== undefined;

/** Один готовий до малювання тайл. */
interface Item {
  img: HTMLImageElement;
  t: TileInfo;
  /** Якір (точка прив'язки); ay — лінія сортування (у дверей змінюється зі станом: у кожного кадру своя). */
  ax: number; ay: number;
  /** Y якоря кадру 1: від нього рахуються зсуви кадрів при малюванні (не змінюється, на відміну від ay). */
  ay0: number;
  /** Рівність ключів сортування (li, n з shared/sort.js в одному числі). */
  tb: number;
  /** Лише двері: лінія сортування кожного кадру. */
  ays: number[] | null;
  flipX: boolean; flipY: boolean;
  level: number; cls: number;
  /** Поверх групи (ROOF_KEY — дах): разом з building визначає, коли тайл гасне. */
  gf: number;
  building: Building | null;
  /** Номер дверей (з 1), 0 — не двері. Кадр дверей = їхній стан (0 — закриті, 1 — відчинені). */
  door: number;
  /** Фіксований кадр, -1 — немає. */
  af: number;
  /** Дах (прапорець 4). */
  roof: boolean;
  /** Тінь (прапорець 8) і її прозорість: тіні підряд малюються в шарі ShadowLayer і не темнішають, де накладаються. */
  shadow: boolean; sop: number;
  /** Рамка кадру 1 (для відсікання за екраном), з запасом на ширші кадри. */
  x0: number; y0: number; x1: number; y1: number;
}

interface Building {
  name: string;
  floors: Map<number, [number, number, number, number, number][]>;
  /** Поточна прозорість за поверхом групи (ROOF_KEY — дах). */
  alpha: Map<number, number>;
  /** Прозорість, коли я ЗА цим будинком (1 — ні): діє на дах і поверхи вище за мій рівень. */
  behind: number;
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
  private order: (Item | Actor)[] = [];
  /** Місце глядача в порядку малювання (індекс першого запису ПІСЛЯ нього). */
  private viewerSlot = 0;
  private viewerLevel = -999;

  /** Шар тіней: тіні підряд не темнішають, де накладаються (як shFlushRun у редакторі). Тест може підставити свій (без браузера). */
  constructor(private shadows: ShadowLayer = new ShadowLayer((w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; })) {}

  async load(): Promise<void> {
    const map = (await (await fetch("/assets/map.json", { cache: "no-store" })).json()) as MapFile;
    if (map.format !== 12) {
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
          img.onerror = () => { console.warn("тайл не завантажився:", id); resolve(); };
          // ?v=<хеш карти>: сервер віддає такі адреси з вічним кешем; нова карта = новий v = нові адреси
          img.src = `/assets/tiles/${id}.png${map.v ? "?v=" + map.v : ""}`;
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
      behind: 1,
    }));
    this.items = map.placements.map((p, idx) => {
      const t = map.tiles[p[0]]!;
      const building = p[7] ? (this.buildings[p[7] - 1] ?? null) : null;
      if (building) building.alpha.set(p[6], 1);
      // Рамка для відсікання: усі кадри (у дверей вони різні).
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const f of t.fr) {
        x0 = Math.min(x0, p[1] + f[2]); y0 = Math.min(y0, p[2] + f[3]);
        x1 = Math.max(x1, p[1] + f[2] + f[1]); y1 = Math.max(y1, p[2] + f[3] + t.h);
      }
      // Частина розрізу (sortLine) має свій ключ сортування (p[12]); ay0 лишається якорем малювання.
      const sortY = typeof p[12] === "number" ? p[12] : p[2];
      return {
        img: imgs.get(p[0])!, t, ax: p[1], ay: sortY, ay0: p[2], tb: p[10] ?? idx, ays: Array.isArray(p[11]) ? p[11] : null,
        flipX: (p[3] & 1) !== 0, flipY: (p[3] & 2) !== 0, roof: (p[3] & 4) !== 0, shadow: (p[3] & 8) !== 0, sop: p[13] ?? 0,
        level: p[4], cls: p[5], gf: p[6], building, door: p[8], af: p[9],
        x0: x0 - 1, y0: y0 - 1, x1: x1 + 1, y1: y1 + 1,
      };
    });
  }

  /** Сервер прислав список ВІДЧИНЕНИХ дверей (id): решта зачинені. */
  setDoors(openIds: string[]): void {
    const open = new Set(openIds);
    const was = this.doorOpen;
    this.doorOpen = this.doors.map((d) => open.has(d.id));
    // Як у редакторі: лінія сортування дверей — за прив'язкою ПОКАЗАНОГО кадру. Змінився стан -> двері на нове місце в списку.
    this.doors.forEach((_d, i) => {
      if ((was[i] === true) === this.doorOpen[i]) return;
      for (let k = 0; k < this.items.length; k++) {
        const it = this.items[k]!;
        if (it.door !== i + 1 || !it.ays) continue;
        const ay = it.ays[this.doorOpen[i] ? 1 : 0];
        if (ay === undefined || ay === it.ay) continue;
        this.items.splice(k, 1);
        it.ay = ay;
        this.items.splice(this.insertAt(it), 0, it);
        break;
      }
    });
  }

  /** Куди вставити тайл у впорядкований список: ключі як SortRules.compare (рівень, клас, y, потім рівність tb). */
  private insertAt(it: Item): number {
    let lo = 0, hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1, o = this.items[mid]!;
      const c = (o.level - it.level) || (o.cls - it.cls) || (o.ay - it.ay) || (o.tb - it.tb);
      if (c <= 0) lo = mid + 1; else hi = mid;
    }
    return lo;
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
   * Повний порядок малювання кадру: готовий статичний список (відсортований за SortRules.compare; довгі текстури вже розрізані на
   * частини зі своїми ключами) + персонажі, злиті з ним за тим самим ключем (рівень, клас, y, позиція шару/номер):
   * персонаж = (його рівень, «без тега», y ніг) і йде ПІСЛЯ всіх тайлів із рівним ключем (як ACTOR у редакторі).
   * Заодно запамʼятовує місце глядача (`viewerSlot`) для «я за будинком». Один прохід по кількох тисячах записів — десятки мікросекунд.
   */
  private buildOrder(viewer: Viewer | null, actors: Actor[]): (Item | Actor)[] {
    interface Extra { level: number; y: number; e: Actor | null }
    const ex: Extra[] = actors.map((a) => ({ level: a.level, y: a.y, e: a }));
    if (viewer) ex.push({ level: viewer.level, y: viewer.y, e: null }); // місце глядача
    ex.sort((a, b) => (a.level - b.level) || (a.y - b.y));
    const out = this.order;
    out.length = 0;
    let j = 0;
    const flush = (s: Item | null) => {
      while (j < ex.length) {
        const e = ex[j]!;
        // Персонаж іде ДО тайла лише за строго меншим ключем (рівні ключі — після тайла)
        if (s && ((e.level - s.level) || (STAND - s.cls) || (e.y - s.ay)) >= 0) break;
        if (e.e) out.push(e.e); else this.viewerSlot = out.length;
        j++;
      }
    };
    for (const s of this.items) { flush(s); out.push(s); }
    flush(null);
    return out;
  }

  /** Кадр: тайли в готовому порядку, персонажі вставлені на свої місця. Прозорість — за будинком. */
  draw(ctx: CanvasRenderingContext2D, v: View, now: number, viewer: Viewer | null, actors: Actor[]): void {
    const order = this.buildOrder(viewer, actors);
    if (viewer) this.fade(viewer, now, order);
    for (let i = 0; i < order.length; i++) {
      const e = order[i]!;
      // Шар тіней лягає на карту перед першим не-тінню (персонаж теж не тінь), як у редакторі.
      if (this.shadows.size && (isActor(e) || !e.shadow)) this.shadows.flush(ctx);
      if (isActor(e)) e.draw(); else this.drawItem(ctx, e, v, now);
    }
    this.shadows.flush(ctx);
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
    const b = it.building;
    if (!b) return 1;
    const behind = (it.roof || it.level > this.viewerLevel) ? b.behind : 1;
    return (b.alpha.get(it.gf) ?? 1) * behind;
  }

  /** Поверх групи під ногами глядача (найвищий, як у редакторі); -1 — я не в цьому будинку. */
  private insideFloor(b: Building, viewer: Viewer): number {
    let inside = -1;
    for (const [gf, list] of b.floors) {
      if (gf === ROOF_KEY || gf <= inside) continue;
      if (list.some(([cx, cy, hw, hh, lv]) => lv === viewer.level &&
        Math.abs(viewer.x - cx) / (hw + INSIDE_PAD_X) + Math.abs(viewer.y - cy) / (hh + INSIDE_PAD_Y) <= 1)) inside = gf;
    }
    return inside;
  }

  /** Будинки, ЗА якими стоїть глядач — як GameCore.fadeGroups: після нього в порядку малювання є тайл групи, що перекриває його рамку. */
  private behindBuildings(viewer: Viewer, now: number, order: (Item | Actor)[]): Set<Building> {
    const out = new Set<Building>();
    const inside = new Set(this.buildings.filter((b) => this.insideFloor(b, viewer) >= 0));
    for (let i = this.viewerSlot; i < order.length; i++) {
      const e = order[i]!;
      if (isActor(e)) continue;
      const it = e, b = it.building;
      if (!b || out.has(b) || inside.has(b)) continue;
      if (it.cls === SortRules.CLS.FLOOR && it.level <= viewer.level) continue; // підлоги його рівня й нижче не рахуються
      const [, sw, ox, oy] = it.t.fr[this.frameOf(it, now)]!;
      const x0 = it.ax + ox, y0 = it.ay0 + oy, x1 = x0 + sw, y1 = y0 + it.t.h;
      if (x0 >= viewer.x + ACTOR_HALF_W || x1 <= viewer.x - ACTOR_HALF_W || y0 >= viewer.y || y1 <= viewer.y - ACTOR_H) continue;
      out.add(b);
    }
    return out;
  }

  /** Назви будинків, за якими стою (для тестів паритету з GameCore.fadeGroups). */
  behindGroups(viewer: Viewer, now: number): string[] {
    return [...this.behindBuildings(viewer, now, this.buildOrder(viewer, []))].map((b) => b.name);
  }

  /** Плавно змінює прозорість будинків: ноги в ромбі підлоги будинку на моєму рівні — поверхи вище за цей і дах гаснуть;
   *  я ЗА будинком — дах і поверхи вище за мій рівень напівпрозорі. */
  private fade(viewer: Viewer, now: number, order: (Item | Actor)[]): void {
    const dt = this.lastFadeTime ? Math.min(0.1, (now - this.lastFadeTime) / 1000) : 0;
    this.lastFadeTime = now;
    this.viewerLevel = viewer.level;
    const step = (cur: number, target: number) => cur + Math.sign(target - cur) * Math.min(Math.abs(target - cur), FADE_PER_SEC * dt);
    const behind = this.behindBuildings(viewer, now, order);
    const stepBehind = (cur: number, target: number) => {
      const st = (1 - BEHIND_ALPHA) * dt * 1000 / BEHIND_MS; // fadeStep редактора
      return cur < target ? Math.min(target, cur + st) : Math.max(target, cur - st);
    };
    for (const b of this.buildings) {
      const inside = this.insideFloor(b, viewer);
      for (const [key, cur] of b.alpha) b.alpha.set(key, step(cur, inside >= 0 && key > inside ? 0 : 1));
      b.behind = stepBehind(b.behind, behind.has(b) ? BEHIND_ALPHA : 1);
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
    // Побите/ще не завантажене зображення: drawImage кинув би помилку й зупинив би весь кадр — просто пропускаємо тайл.
    if (it.img.naturalWidth === 0) return;
    if (it.x0 >= v.right || it.x1 <= v.left || it.y0 >= v.bottom || it.y1 <= v.top) return;
    const [sx, sw, ox, oy] = it.t.fr[this.frameOf(it, now)]!;
    const h = it.t.h;
    // Лівий верхній кут — Math.round, як у редакторі (GameCore.drawParams).
    const bx = Math.round(it.ax + ox), by = Math.round(it.ay0 + oy);
    // Тінь (без відзеркалення, не напівпрозора разом з будинком) — у спільний шар тіней, а не прямо на карту.
    if (it.shadow && alpha === 1 && !it.flipX && !it.flipY) {
      this.shadows.add({ img: it.img, sx, sw, sh: h, x: bx, y: by, op: it.sop });
      return;
    }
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
