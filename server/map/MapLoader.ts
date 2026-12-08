// ============================================================================
// server/map/MapLoader.ts
// Завантажує серверну частину карти (data/server-map.json): межі, спавни, двері та індекс колізій для core/movement.js.
// Колізії, зони переходів між поверхами і колізії кадрів дверей лежать у ТОМУ Ж форматі, що в експорті редактора —
// рахує їх лише ядро (TWMove). Картинок тут немає — сервер їх не потребує.
// ============================================================================
import fs from "node:fs";
import { TWMove, type CoreCollision, type MapPlacement } from "../../shared/core.js";

/** Двері: стан (спільний для всіх гравців) + зона. Колізію кадрів дає редактор і рахує ядро (кадр 0 — закриті, 1 — відчинені). */
export interface Door {
  /** Стабільний id (id розміщення з редактора): за ним зберігається стан між перезапусками. */
  id: string;
  floor: number;
  /** Центр дверей — від нього міряється відстань «гравець поряд». */
  cx: number;
  cy: number;
  /** Колізія кадру 1 (закриті двері) — лише щоб знати, хто стоїть у проході. */
  closed: CoreCollision[];
  /** Колізія кадру 2 (відчинені двері). */
  open: CoreCollision[];
  /** Зона дверей (область «двері» з редактора): поки в ній хтось стоїть, двері не зачиняються; відчиняючись, вони виштовхують усіх з неї. */
  zone: CoreCollision[];
  isOpen: boolean;
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number; }

export interface GameMap {
  name: string;
  bounds: Bounds;
  /** Індекс для core/movement.js (TWMove.makeIndex): суцільні колізії по поверхах, зони переходів, колізії кадрів дверей. */
  index: unknown;
  /** Скільки суцільних колізій і зон переходів у карті (для журналу). */
  stats: { solids: number; transitions: number };
  /** Точки спавну, задані в редакторі. Якщо порожньо — сервер шукає вільне місце сам. */
  spawns: { x: number; y: number }[];
  doors: Door[];
  doorsById: Map<string, Door>;
  /** Кадр розміщення для ядра: двері відчинені -> 1, зачинені -> 0. */
  frameOf: (placementId: string) => number;
}

interface RawDoor { id: string; floor: number; cx: number; cy: number; zone: { x: number; y: number }[][]; }
interface RawFrameCollision extends CoreCollision { placementId: string; frame: number; }
export interface RawServerMap {
  name: string;
  bounds: Bounds;
  spawns?: { x: number; y: number }[];
  collisions: CoreCollision[];
  frameCollisions?: RawFrameCollision[];
  placements?: MapPlacement[];
  tiles?: Record<string, { frames?: unknown[] }>;
  doors?: RawDoor[];
}

export function buildMap(raw: RawServerMap): GameMap {
  const frames = raw.frameCollisions ?? [];
  const doors: Door[] = (raw.doors ?? []).map((d) => ({
    id: d.id, floor: d.floor, cx: d.cx, cy: d.cy, isOpen: false,
    closed: frames.filter((c) => c.placementId === d.id && c.frame === 0),
    open: frames.filter((c) => c.placementId === d.id && c.frame === 1),
    zone: d.zone.map((pts): CoreCollision => ({ shape: "poly", pts })),
  }));
  const doorsById = new Map<string, Door>(doors.map((d) => [d.id, d]));
  const index = TWMove.makeIndex({ collisions: raw.collisions, placements: raw.placements ?? [], frameCollisions: frames, tiles: raw.tiles ?? {} });
  return {
    name: raw.name, bounds: raw.bounds, index, spawns: raw.spawns ?? [], doors, doorsById,
    stats: { solids: raw.collisions.filter((c) => (c.type ?? "solid") === "solid").length, transitions: raw.collisions.filter((c) => c.type === "floorTransition").length },
    frameOf: (id) => (doorsById.get(id)?.isOpen ? 1 : 0),
  };
}

export function loadMap(file: string): GameMap {
  return buildMap(JSON.parse(fs.readFileSync(file, "utf8")) as RawServerMap);
}
