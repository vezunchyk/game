// ============================================================================
// client/render/MapRenderer.ts
// Малює карту з TileWeaver. Порядок такий самий, як у редакторі:
//
//   ПОВЕРХ -> Z -> Y
//
//   1. Групи малювання за поверхом і дахом, які задані в редакторі (поверх/дах розміщення), від нижньої до верхньої:
//        поверх 1 -> поверх 2 -> ... -> дах. Шари редактора порядку не задають.
//   2. Усередині групи ВСІ тайли йдуть за z, при рівному z — за y точки опори (чим нижче на екрані, тим пізніше).
//      Теги з редактора (таблиця map-src/tags.json): «під гравцем» (напр. Підлога) малюється першою у своєму поверсі;
//      «над гравцем» (напр. Балка) завжди накриває персонажа, коли перекриває його. Більше винятків немає. Усе інше (стіни, сходи, перемички, бордюр) — за z і y, без правил «для цього виду».
//   3. Персонаж — у групі свого поверху. З тайлами він порівнюється ЛИШЕ за y ніг (z на нього не діє):
//      тайл, що перекриває персонажа і має sy >= y ніг (рівні — тайл), малюється НАД ним; тайл з sy < y — ПІД ним;
//      тайл з тегом «над гравцем» — завжди над. Тайли між собою лишаються в порядку z,y: персонаж ставиться після
//      останнього тайла «за ним», а тайли «перед ним», що в списку (через менший z) стоять раніше, домальовуються
//      поверх нього — обрізані прямокутником персонажа. Персонаж на сходах має level верхнього поверху.
//
// БУДИНОК = група з редактора (напр. «б1», поле group у розміщення). «Я в будинку» = ноги стоять на ромбі підлоги
// цього будинку на моєму поверсі. Тоді поверхи вище мого і дах цього будинку гаснуть; нижні поверхи не чіпаємо.
// Тайли без групи (трава) ніколи не гаснуть і нічого не вмикають.
// ============================================================================

/** Як швидко верх будинку зникає/з'являється (за секунду, 0..1). */
const FADE_PER_SEC = 5;
/** Запас навколо ромба підлоги (світові px), щоб «в будинку» не мигало на порозі. */
const INSIDE_PAD_X = 8;
const INSIDE_PAD_Y = 4;
/** Прямокутник персонажа для перевірки «перекриває»: від ніг вгору. */
const ACTOR_HALF_W = 24;
const ACTOR_H = 64;
/** Ключ даху в прозорості будинку (вище будь-якого поверху). */
const ROOF_KEY = 1000;

interface TileInfo {
  w: number; h: number; frames: number; frameMs: number; loop: number;
  /** Зсув малювання кадру відносно кадру 1 (різні pivot): [dx, dy]. Немає — усі кадри в одному місці. */
  fo?: [number, number][];
  /** Двері: номери кадрів [закриті, відчинені] (за позначкою стану кадру в редакторі). */
  df?: [number, number];
}
interface GroupInfo { floor: number; roof: number; }

/** [..., building, door(номер дверей з 1, 0 = не двері)] — [id, x0, y0, z, key, flags(1=flipX, 2=flipY, 4=дах, біти 3..6=поверх, 128=тег «під гравцем», 256=тег «над гравцем»), gx, gy, pvx, pvy, axis, ax, sy, група, будинок(0 = немає, інакше номер у buildings з 1)] */
export type Placement = [string, number, number, number, number, number, number, number, number, number, number, number, number, number, number?, number?];

export interface BuildingInfo {
  name: string;
  /** Ромби підлоги за номером поверху: [центр x, центр y, півширина, піввисота]. */
  floors: Record<string, [number, number, number, number][]>;
}

/** Двері на карті: id (id розміщення з редактора), поверх і центр (для кнопки «двері поряд»). */
export interface DoorInfo { id: string; floor: number; cx: number; cy: number; }

export interface MapFile {
  format?: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  tiles: Record<string, TileInfo>;
  groups: GroupInfo[];
  buildings?: BuildingInfo[];
  doors?: DoorInfo[];
  placements: Placement[];
}

export interface View { left: number; top: number; right: number; bottom: number; }

/** Один готовий до малювання тайл. */
interface Item {
  img: HTMLImageElement;
  x: number; y: number; w: number; h: number;
  frames: number; frameMs: number; loop: boolean;
  fo?: [number, number][];
  df: [number, number];
  flipX: boolean; flipY: boolean;
  /** Точка, навколо якої віддзеркалюється. */
  pvx: number; pvy: number;
  z: number;
  /** Точка опори: за sy сортуємо. */
  ax: number; sy: number;
  /** Тег «під гравцем» (напр. Підлога): завжди під персонажем. */
  ground: boolean;
  /** Тег «над гравцем» (напр. Балка): завжди над персонажем, коли перекриває його. */
  over: boolean;
  /** Поверх тайла (ROOF_KEY = дах); разом з building визначає, коли тайл гасне. */
  floor: number;
  building: Building | null;
  /** Номер дверей (з 1), 0 — не двері. Кадр дверей визначає їхній стан (0 — закриті, 1 — відчинені), а не анімація. */
  door: number;
}

interface Building {
  name: string;
  floors: Map<number, [number, number, number, number][]>;
  /** Поточна прозорість за ключем поверху (ROOF_KEY — дах). */
  alpha: Map<number, number>;
}

/** Група малювання одного поверху (або даху): підлоги-ромби (першими) і решта (разом з персонажами). */
interface Group {
  floor: number;
  roof: boolean;
  under: Item[];
  stand: Item[];
}

/** Хто в кадрі: персонаж у цілих світових координатах (ноги) і поверх, на якому його малювати. */
export interface Actor {
  x: number; y: number;
  level: number;
  draw: () => void;
}

/** Глядач (моя камера): ноги, поверх, на якому я зараз, і рівень малювання (на сходах — верхній поверх). */
export interface Viewer { x: number; y: number; floor: number; level: number; }

export class MapRenderer {
  bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private groups: Group[] = [];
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

  /** Будує списки малювання з даних карти (окремо від завантаження — щоб перевіряти в тестах без браузера). */
  build(map: MapFile, imgs: Map<string, HTMLImageElement>): void {
    this.bounds = map.bounds;
    this.doors = map.doors ?? [];
    this.doorOpen = this.doors.map(() => false);
    this.groups = map.groups.map((g) => ({ floor: g.floor, roof: g.roof === 1, under: [], stand: [] }));
    this.buildings = (map.buildings ?? []).map((b) => ({
      name: b.name,
      floors: new Map<number, [number, number, number, number][]>(Object.entries(b.floors).map(([n, d]): [number, [number, number, number, number][]] => [Number(n), d])),
      alpha: new Map<number, number>(),
    }));
    for (const p of map.placements) {
      const t = map.tiles[p[0]]!;
      const g = this.groups[p[13]]!;
      const building = p[14] ? (this.buildings[p[14] - 1] ?? null) : null;
      const floor = g.roof ? ROOF_KEY : g.floor;
      const item: Item = {
        img: imgs.get(p[0])!, x: p[1], y: p[2], w: t.w / t.frames, h: t.h,
        frames: t.frames, frameMs: t.frameMs, loop: t.loop === 1, fo: t.fo, df: t.df ?? [0, 1],
        flipX: (p[5] & 1) !== 0, flipY: (p[5] & 2) !== 0, pvx: p[8], pvy: p[9],
        z: p[3], ax: p[11], sy: p[12], ground: (p[5] & 128) !== 0, over: (p[5] & 256) !== 0, floor, building, door: p[15] ?? 0,
      };
      if (building) building.alpha.set(floor, 1);
      // Дах — просто за (z, y); у поверсі підлога (тег «Підлога») йде першою (її ніщо не закриває, по ній ходять).
      const underGroup = g.roof || item.ground;
      (underGroup ? g.under : g.stand).push(item);
    }
    const byZY = (a: Item, b: Item) => a.z - b.z || a.sy - b.sy;
    for (const g of this.groups) { g.under.sort(byZY); g.stand.sort(byZY); }
  }

  /** Сервер прислав список ВІДЧИНЕНИХ дверей (id): решта зачинені. */
  setDoors(openIds: string[]): void {
    const open = new Set(openIds);
    this.doorOpen = this.doors.map((d) => open.has(d.id));
  }

  /** Найближчі двері на поверсі floor, до яких можна дотягнутись (відстань до центру; по вертикалі вдвічі менше — ізометрія). */
  nearestDoor(x: number, y: number, floor: number, reach: number): { id: string; open: boolean } | null {
    let best: { id: string; open: boolean } | null = null, bestD = reach + 1;
    this.doors.forEach((d, i) => {
      if (d.floor !== floor) return;
      const dist = Math.hypot(x - d.cx, (y - d.cy) * 2);
      if (dist <= reach && dist < bestD) { bestD = dist; best = { id: d.id, open: this.doorOpen[i] === true }; }
    });
    return best;
  }

  /** Кадр: групи по черзі; у кожному поверсі — підлога, далі тайли й персонажі. Прозорість — за будинком. */
  draw(ctx: CanvasRenderingContext2D, v: View, now: number, viewer: Viewer, actors: Actor[]): void {
    this.fade(viewer, now);
    const floorGroups = this.groups.filter((g) => !g.roof && g.floor >= 1);
    const actorsOf = new Map<Group, Actor[]>();
    for (const a of actors) {
      // Поверх персонажа: найвища група, що не вища за його level (нижчої немає — найнижча).
      let target: Group | undefined;
      for (const g of floorGroups) if (g.floor <= a.level) target = g;
      target ??= floorGroups[0];
      if (!target) continue;
      let list = actorsOf.get(target);
      if (!list) actorsOf.set(target, (list = []));
      list.push(a);
    }

    for (const g of this.groups) {
      for (const it of g.under) this.drawItem(ctx, it, v, now);
      const acts = actorsOf.get(g);
      if (!acts) { for (const it of g.stand) this.drawItem(ctx, it, v, now); continue; }
      // Для кожного персонажа — місце в списку і тайли «перед ним», що малюються раніше за нього (їх домалюємо поверх).
      const slots = acts.map((a) => ({ a, ...this.slotOf(g.stand, a) })).sort((p, q) => p.at - q.at || p.a.y - q.a.y);
      let j = 0;
      const put = (s: (typeof slots)[number]): void => {
        s.a.draw();
        if (!s.redo.length) return;
        // Тайли, що перед персонажем за y, але стоять у списку раніше (менший z): домальовуємо лише в межах персонажа.
        ctx.save();
        ctx.beginPath();
        ctx.rect(s.a.x - ACTOR_HALF_W, s.a.y - ACTOR_H, ACTOR_HALF_W * 2, ACTOR_H);
        ctx.clip();
        for (const it of s.redo) this.drawItem(ctx, it, v, now);
        ctx.restore();
      };
      for (let i = 0; i < g.stand.length; i++) {
        while (j < slots.length && slots[j]!.at <= i) put(slots[j++]!);
        this.drawItem(ctx, g.stand[i]!, v, now);
      }
      while (j < slots.length) put(slots[j++]!);
    }
  }

  /**
   * Місце персонажа в списку. Рішення лише за y ніг і тегом «над гравцем», z не враховується:
   *  - «перед» персонажем = перекриває його і (sy >= y ніг або тег «над гравцем»); «за» ним = перекриває і sy < y.
   *  - Немає конфлікту (усі «за» стоять у списку раніше за всі «перед») — як було: перед першим «перед».
   *  - Конфлікт (тайл «перед» має менший z і стоїть у списку раніше за тайл «за»): персонаж іде після останнього «за»,
   *    а ті «перед» тайли повертаються в redo — їх домалюють поверх персонажа.
   */
  private slotOf(list: Item[], a: Actor): { at: number; redo: Item[] } {
    const left = a.x - ACTOR_HALF_W, right = a.x + ACTOR_HALF_W, top = a.y - ACTOR_H, bottom = a.y;
    const front: number[] = [];
    let afterLastBehind = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i]!;
      if (it.x >= right || it.x + it.w <= left || it.y >= bottom || it.y + it.h <= top) continue;
      if (this.alphaOf(it) <= 0.01) continue;
      if (it.over || it.sy >= a.y) front.push(i);
      else afterLastBehind = i + 1;
    }
    const firstFront = front.length ? front[0]! : list.length;
    if (firstFront >= afterLastBehind) return { at: firstFront, redo: [] };
    return { at: afterLastBehind, redo: front.filter((i) => i < afterLastBehind).map((i) => list[i]!) };
  }

  /** Прозорість тайла: лише тайли будинку (з групою), і лише ті, що вище за мій поверх або дах. */
  private alphaOf(it: Item): number {
    return it.building ? (it.building.alpha.get(it.floor) ?? 1) : 1;
  }

  /** Плавно змінює прозорість будинків: я на ромбі підлоги будинку — поверхи вище мого поверху і дах гаснуть. */
  private fade(viewer: Viewer, now: number): void {
    const dt = this.lastFadeTime ? Math.min(0.1, (now - this.lastFadeTime) / 1000) : 0;
    this.lastFadeTime = now;
    const step = (cur: number, target: number) => cur + Math.sign(target - cur) * Math.min(Math.abs(target - cur), FADE_PER_SEC * dt);
    for (const b of this.buildings) {
      const inside = (b.floors.get(viewer.floor) ?? []).some(([cx, cy, hw, hh]) =>
        Math.abs(viewer.x - cx) / (hw + INSIDE_PAD_X) + Math.abs(viewer.y - cy) / (hh + INSIDE_PAD_Y) <= 1);
      for (const [key, cur] of b.alpha) b.alpha.set(key, step(cur, inside && key > viewer.floor ? 0 : 1));
    }
  }

  private drawItem(ctx: CanvasRenderingContext2D, it: Item, v: View, now: number): void {
    const alpha = this.alphaOf(it);
    if (alpha <= 0.01) return;
    if (it.x >= v.right || it.x + it.w <= v.left || it.y >= v.bottom || it.y + it.h <= v.top) return;
    // Двері: кадр за станом (закриті/відчинені — з позначки кадру). Решта: стоїть на кадрі 1, а крутиться лише з галочкою "Грати постійно".
    const frame = it.door ? it.df[this.doorOpen[it.door - 1] ? 1 : 0] : it.frames > 1 && it.loop ? Math.floor(now / it.frameMs) % it.frames : 0;
    // Кожен кадр має свій pivot: якір один, а картинка кадру зсунута на fo[frame] (до віддзеркалення — воно навколо якоря).
    const dx = it.fo?.[frame]?.[0] ?? 0, dy = it.fo?.[frame]?.[1] ?? 0;
    if (alpha < 1) ctx.globalAlpha = alpha;
    if (it.flipX || it.flipY) {
      // Віддзеркалення навколо pivot (як у редакторі).
      ctx.save();
      ctx.translate(it.pvx, it.pvy);
      ctx.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
      ctx.drawImage(it.img, frame * it.w, 0, it.w, it.h, it.x + dx - it.pvx, it.y + dy - it.pvy, it.w, it.h);
      ctx.restore();
    } else {
      ctx.drawImage(it.img, frame * it.w, 0, it.w, it.h, it.x + dx, it.y + dy, it.w, it.h);
    }
    if (alpha < 1) ctx.globalAlpha = 1;
  }
}
