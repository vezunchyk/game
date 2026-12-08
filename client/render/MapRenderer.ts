// ============================================================================
// client/render/MapRenderer.ts
// Малює карту з TileWeaver. ПОРЯДОК малювання, «я в будинку», підйом поверху й геометрію тайлів рахує ЯДРО (core/):
// той самий код, що в «Перегляді» редактора. Тут лише картинки: звести дані карти до ядра, намалювати список, який воно віддало,
// і плавно гасити верх будинку (це рішення клієнта: ядро лише каже, що має зникнути — TWScene.hiddenFor).
//
//   TWScene.order(...)  — повний порядок малювання (тайли + персонажі) від заднього до переднього
//   TWScene.hiddenFor   — яку частину будинку сховати, коли я всередині
//   TWGeometry.bbox     — де на екрані стоїть тайл (точка прив'язки, pivot кадру, підйом на поверх)
// ============================================================================
import { TWGeometry, TWScene, type CoreProject, type MapPlacement, type MapTile } from "../../shared/core.js";

/** Як швидко верх будинку зникає/з'являється (за секунду, 0..1). */
const FADE_PER_SEC = 5;

/** Двері на карті: id (id розміщення з редактора), поверх і центр (для кнопки «двері поряд»). */
export interface DoorInfo { id: string; floor: number; cx: number; cy: number; }

export interface MapFile {
  format?: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  project: { gridType: CoreProject["gridType"]; cellSize: number; floorH?: number; tiles: Record<string, MapTile>; tileFolders?: CoreProject["tileFolders"] };
  doors?: DoorInfo[];
  placements: MapPlacement[];
}

export interface View { left: number; top: number; right: number; bottom: number; }

/** Готовий до малювання тайл: картинка + рамка кожного кадру (дверям — по рамці на кадр, у кожного кадру свій pivot). */
interface Item {
  img: HTMLImageElement;
  tile: MapTile;
  frames: number;
  /** Рамки кадрів у координатах екрана (вже з підйомом поверху). Один кадр — одна рамка. */
  boxes: ReturnType<typeof TWGeometry.bbox>[];
  flipX: boolean; flipY: boolean;
  /** Номер дверей (з 1), 0 — не двері. Кадр дверей визначає їхній стан (0 — закриті, 1 — відчинені), а не анімація. */
  door: number;
  /** Прозорість верху будинку, до якого належить тайл (null — тайл без групи, не гасне). */
  fade: Fade | null;
}

/** Одна «частина будинку» (група + поверх або дах), що гасне разом. */
interface Fade { rep: MapPlacement; alpha: number; }

/** Хто в кадрі: ноги в координатах клітинки, поверх і функція малювання (їй дають екранну позицію ніг — вже піднятих на поверх). */
export interface Actor {
  x: number; y: number;
  floor: number;
  draw: (x: number, y: number) => void;
}

/** Глядач (моя камера): ноги в координатах клітинки і мій поверх. */
export interface Viewer { x: number; y: number; floor: number; }

type Box = ReturnType<typeof TWGeometry.bbox>;

export class MapRenderer {
  bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private project!: CoreProject;
  private ctx: unknown = null;
  private floorH = 64;
  private placements: MapPlacement[] = [];
  private items = new Map<MapPlacement, Item>();
  private fades: Fade[] = [];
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
      Object.keys(map.project.tiles).map(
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

  /** Зводить дані карти до ядра (окремо від завантаження — щоб перевіряти в тестах без браузера). */
  build(map: MapFile, imgs: Map<string, HTMLImageElement>): void {
    this.bounds = map.bounds;
    this.doors = map.doors ?? [];
    this.doorOpen = this.doors.map(() => false);
    this.floorH = map.project.floorH && map.project.floorH > 0 ? map.project.floorH : 64;
    this.project = { gridType: map.project.gridType, cellSize: map.project.cellSize, floorH: this.floorH, tiles: map.project.tiles, tileFolders: map.project.tileFolders ?? [], placements: map.placements };
    this.ctx = TWScene.makeContext(this.project);
    this.placements = map.placements;
    this.items = new Map();
    this.fades = [];
    const fadeByKey = new Map<string, Fade>();
    const doorIndex = new Map(this.doors.map((d, i) => [d.id, i + 1]));
    const grid = { gridType: this.project.gridType, cellSize: this.project.cellSize };

    for (const p of this.placements) {
      const tile = map.project.tiles[p.tileId];
      const img = imgs.get(p.tileId);
      if (!tile || !img) continue;
      const frames = tile.frames && tile.frames.length > 1 ? tile.frames.length : Math.max(1, Math.floor(tile.animFrames ?? 1));
      const boxes: Box[] = [];
      for (let f = 0; f < frames; f++) boxes.push(TWGeometry.bbox(grid, tile, p, this.floorH, f));
      // Верх будинку гасне цілою частиною: група + поверх (або дах). Розміщення без групи не гаснуть ніколи.
      let fade: Fade | null = null;
      if (p.group) {
        const key = p.group + "|" + (p.isRoof ? "roof" : TWScene.floorOf(p));
        fade = fadeByKey.get(key) ?? null;
        if (!fade) { fade = { rep: p, alpha: 1 }; fadeByKey.set(key, fade); this.fades.push(fade); }
      }
      this.items.set(p, { img, tile, frames, boxes, flipX: !!p.flipX, flipY: !!p.flipY, door: p.id ? doorIndex.get(p.id) ?? 0 : 0, fade });
    }
  }

  /** Де малювати персонажа на екрані: ноги в клітинці, піднімаємо на поверх. */
  drawPos(x: number, y: number, floor: number): { x: number; y: number } {
    return TWScene.actorDrawPos(this.ctx, { x, y, floor });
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

  /** Кадр: ядро дає порядок (тайли й персонажі разом), ми малюємо його, гасячи верх будинку, в якому я стою. */
  draw(ctx: CanvasRenderingContext2D, v: View, now: number, viewer: Viewer, actors: Actor[]): void {
    this.fade(viewer, now);
    // viewer: -1 — ядро нічого не ховає саме: гасіння плавне, тож тайл лишається в порядку, поки не зникне зовсім.
    const { order } = TWScene.order(this.ctx, this.placements, actors as unknown as Parameters<typeof TWScene.order>[2], { viewer: -1 });
    for (const e of order) {
      if (e.kind === "actor") {
        const a = e.actor as unknown as Actor;
        const at = this.drawPos(a.x, a.y, a.floor);
        a.draw(at.x, at.y);
        continue;
      }
      const it = this.items.get(e.p as MapPlacement);
      if (it) this.drawItem(ctx, it, v, now);
    }
  }

  /** ?debug: точки прив'язки (за ними сортується) всіх тайлів у кадрі. */
  drawDebug(ctx: CanvasRenderingContext2D, v: View): void {
    ctx.fillStyle = "rgba(255,230,0,0.95)";
    for (const it of this.items.values()) {
      const b = it.boxes[0]!;
      if (b.ax < v.left || b.ax > v.right || b.ay < v.top || b.ay > v.bottom) continue;
      ctx.fillRect(b.ax - 1, b.ay - 1, 3, 3);
    }
  }

  /** Підйом поверху (px) для малювання колізій у ?debug. */
  liftOf(floor: number): number { return this.floorH * (Math.max(1, floor) - 1); }

  /** Плавно змінює прозорість будинків за ядром: я на підлозі будинку — поверхи вище мого і дах гаснуть. */
  private fade(viewer: Viewer, now: number): void {
    const dt = this.lastFadeTime ? Math.min(0.1, (now - this.lastFadeTime) / 1000) : 0;
    this.lastFadeTime = now;
    const inside = TWScene.insideGroups(this.ctx, this.placements, viewer.x, viewer.y, viewer.floor);
    for (const f of this.fades) {
      const target = TWScene.hiddenFor(f.rep, inside, viewer.floor) ? 0 : 1;
      f.alpha += Math.sign(target - f.alpha) * Math.min(Math.abs(target - f.alpha), FADE_PER_SEC * dt);
    }
  }

  private drawItem(ctx: CanvasRenderingContext2D, it: Item, v: View, now: number): void {
    const alpha = it.fade ? it.fade.alpha : 1;
    if (alpha <= 0.01) return;
    // Як у редакторі: анімація стоїть на кадрі 1, а крутиться лише з галочкою "Грати постійно"; двері — за станом.
    const frame = it.door ? (this.doorOpen[it.door - 1] ? 1 : 0)
      : it.frames > 1 && it.tile.animLoop ? Math.floor(now / (it.tile.animFrameMs || 150)) % it.frames : 0;
    const b = it.boxes[frame] ?? it.boxes[0]!;
    // Піксель-арт: рамка в цілих пікселях (як і в редакторі), pivot — там, де він лежить у цій рамці.
    const x0 = Math.round(b.x0), y0 = Math.round(b.y0);
    if (x0 >= v.right || x0 + b.w <= v.left || y0 >= v.bottom || y0 + b.h <= v.top) return;
    // Джерело кадру в смузі: тайл зі своїми кадрами (двері) — за frames[i], решта — рівні кадри.
    const fr = it.tile.frames && it.tile.frames.length > 1 ? it.tile.frames[frame] : null;
    const srcW = fr ? fr.w : it.tile.w / it.frames;
    const srcX = fr ? fr.x : frame * srcW;
    if (alpha < 1) ctx.globalAlpha = alpha;
    if (it.flipX || it.flipY) {
      // Віддзеркалення навколо pivot (як у редакторі).
      const pvx = x0 + b.w * b.pv.x, pvy = y0 + b.h * b.pv.y;
      ctx.save();
      ctx.translate(pvx, pvy);
      ctx.scale(it.flipX ? -1 : 1, it.flipY ? -1 : 1);
      ctx.drawImage(it.img, srcX, 0, srcW, it.tile.h, x0 - pvx, y0 - pvy, b.w, b.h);
      ctx.restore();
    } else {
      ctx.drawImage(it.img, srcX, 0, srcW, it.tile.h, x0, y0, b.w, b.h);
    }
    if (alpha < 1) ctx.globalAlpha = 1;
  }
}
