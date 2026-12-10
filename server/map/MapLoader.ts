// ============================================================================
// server/map/MapLoader.ts
// Завантажує серверну частину карти: межі, колізії, переходи між рівнями, маску підлоги, спавни, двері.
// Усе — за РІВНЯМИ шарів редактора (level). Картинок тут немає — сервер їх не потребує.
// ============================================================================
import fs from "node:fs";
import { SPAWN_LEVEL } from "../../shared/constants.js";

/** Один суцільний багатокутник-перешкода. */
export interface Poly {
  /** Рівень, на якому діє ця колізія. */
  level: number;
  /** Вершини [x, y, x, y, ...] у вигляді плоского масиву (швидше для перебору). */
  pts: number[];
  /** Габаритний прямокутник — швидко відсіює полігони, які точно не підходять. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Зона переходу між рівнями (floorTransition з редактора), як у «Перегляді»: зони йдуть ПАРАМИ —
 * «level -> toLevel» і впритик до неї «toLevel -> level». Правило зміни рівня — Movement.updateLevel.
 */
export interface Transition extends Poly {
  id: string;
  /** Рівень, куди веде зона. */
  toLevel: number;
}

/** Ромб підлоги поверху групи 2+: на рівні, де такі є, гравець стоїть лише в них (або в зоні переходу; див. isBlocked). */
export interface FloorTile { level: number; cx: number; cy: number; hw: number; hh: number; }

/** Двері: колізії кадрів (закриті/відчинені — по кілька багатокутників) з редактора і зона дверей; стан спільний для всіх гравців. */
export interface Door {
  /** Стабільний id (id розміщення з редактора): за ним зберігається стан між перезапусками. */
  id: string;
  level: number;
  /** Центр дверей — від нього міряється відстань «гравець поряд». */
  cx: number;
  cy: number;
  /** Колізія кадру 1 (закриті двері). */
  closed: Poly[];
  /** Колізія кадру 2 (відчинені двері). */
  open: Poly[];
  /** Зона дверей (область «двері» з редактора): поки в ній хтось стоїть, двері не зачиняються; відчиняючись, вони виштовхують усіх з неї. */
  zone: Poly[];
  isOpen: boolean;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface GameMap {
  name: string;
  bounds: Bounds;
  collisions: Poly[];
  /** Колізії, розкладені по рівнях: byLevel.get(n) — лише ті, що діють на рівні n. */
  byLevel: Map<number, Poly[]>;
  transitions: Transition[];
  floorMask: FloorTile[];
  /** Точки спавну, задані в редакторі. Якщо порожньо — сервер шукає вільне місце сам. */
  spawns: { x: number; y: number; level: number }[];
  doors: Door[];
  doorsById: Map<string, Door>;
  /** Двері, розкладені по рівнях (колізія дверей діє лише на своєму рівні). */
  doorsByLevel: Map<number, Door[]>;
}

function toPoly(c: { pts: [number, number][] }, level: number): Poly {
  const pts: number[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of c.pts) {
    pts.push(x, y);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return { level, pts, minX, minY, maxX, maxY };
}

function groupBy<T extends { level: number }>(list: T[]): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const it of list) {
    if (!m.has(it.level)) m.set(it.level, []);
    m.get(it.level)!.push(it);
  }
  return m;
}

export function loadMap(file: string): GameMap {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  if (raw.stairs !== undefined || (raw.collisions ?? []).some((c: { floor?: unknown }) => c.floor !== undefined)) {
    // Карта зібрана старою збіркою (поверхи замість рівнів) — жодного режиму сумісності.
    throw new Error(`${file}: стара серверна карта (поверхи). Перезбери карту: npm run build-map -- map-src/map.json`);
  }
  const collisions: Poly[] = raw.collisions.map((c: { pts: [number, number][]; level: number }) => toPoly(c, c.level));
  const transitions: Transition[] = (raw.transitions ?? []).map(
    (t: { id: string; pts: [number, number][]; level: number; toLevel: number }) => ({ ...toPoly(t, t.level), id: t.id, toLevel: t.toLevel }),
  );
  const floorMask: FloorTile[] = (raw.floorMask ?? []).map(
    ([level, cx, cy, hw, hh]: [number, number, number, number, number]) => ({ level, cx, cy, hw, hh }),
  );
  const doors: Door[] = (raw.doors ?? []).map(
    (d: { id: string; level: number; cx: number; cy: number; closed: [number, number][][]; open: [number, number][][]; zone: [number, number][][] }) => ({
      id: d.id, level: d.level, cx: d.cx, cy: d.cy,
      closed: d.closed.map((pts) => toPoly({ pts }, d.level)),
      open: d.open.map((pts) => toPoly({ pts }, d.level)),
      zone: d.zone.map((pts) => toPoly({ pts }, d.level)),
      isOpen: false,
    }),
  );
  const spawns = (raw.spawns ?? []).map((s: { x: number; y: number; level?: number }) => ({ x: s.x, y: s.y, level: Number.isFinite(s.level) ? s.level! : SPAWN_LEVEL }));
  return {
    name: raw.name, bounds: raw.bounds, collisions, byLevel: groupBy(collisions), transitions, floorMask, spawns,
    doors, doorsById: new Map<string, Door>(doors.map((d) => [d.id, d])), doorsByLevel: groupBy(doors),
  };
}
