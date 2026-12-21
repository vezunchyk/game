// Тести логіки руху: швидкість, діагоналі, стіни, захист від читів, колізії за рівнем, переходи між рівнями як у редакторі.
import assert from "node:assert/strict";
import { PLAYER_SPEED, TICK_RATE } from "../shared/constants.js";
import { stepPlayer, sanitizeInput, dirFromVector } from "../server/game/Movement.js";
import { isBlocked } from "../server/game/Collision.js";
import { Player } from "../server/game/Player.js";
import type { GameMap, Poly, Transition } from "../server/map/MapLoader.js";
import { updateLevel } from "../server/game/Movement.js";
import "../shared/sort.js";
import "../shared/game-core.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G = (globalThis as any).GameCore;
/** Прямокутник як багатокутник рівня level. */
const rect = (level: number, x0: number, y0: number, x1: number, y1: number): Poly =>
  ({ level, pts: [x0, y0, x1, y0, x1, y1, x0, y1], minX: x0, minY: y0, maxX: x1, maxY: y1 });

const openMap: GameMap = { name: "open", bounds: { minX: -5000, minY: -5000, maxX: 5000, maxY: 5000 }, collisions: [], byLevel: new Map(), transitions: [], floorMask: [], spawns: [], doors: [], doorsById: new Map(), doorsByLevel: new Map() };

/** Симулює 1 секунду руху з наміром (ix, iy), повертає зсув НА ЕКРАНІ (швидкість однакова в усіх напрямках). */
function worldDistanceIn1s(ix: number, iy: number, map = openMap): number {
  const p = new Player(1, "t", 0, 0);
  const s = sanitizeInput(ix, iy);
  p.inputX = s.x; p.inputY = s.y; p.inputAt = Date.now();
  for (let i = 0; i < TICK_RATE; i++) { p.inputAt = Date.now(); stepPlayer(p, map, Date.now(), 600); }
  return Math.hypot(p.x, p.y);
}

export function run(): void {
  // 1. Швидкість однакова в усіх 16 напрямках (немає "подвійної" діагоналі)
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2;
    const d = worldDistanceIn1s(Math.cos(ang), Math.sin(ang));
    assert.ok(Math.abs(d - PLAYER_SPEED) < 1, `напрямок ${a}: пройдено ${d.toFixed(2)}, очікувалось ${PLAYER_SPEED}`);
  }
  // 2. Читерський вектор (1000, 1000) обрізається до довжини 1
  const cheat = worldDistanceIn1s(1000, 1000);
  assert.ok(Math.abs(cheat - PLAYER_SPEED) < 1, `читерський вектор дав ${cheat}`);
  // 3. Сміття (NaN, Infinity, рядки) = стоїмо
  assert.deepEqual(sanitizeInput(NaN, Infinity), { x: 0, y: 0 });
  assert.deepEqual(sanitizeInput("5", {}), { x: 0, y: 0 });
  // 4. Слабкий нахил джойстика повільніший (аналог), але не швидший
  const half = worldDistanceIn1s(0.5, 0);
  assert.ok(Math.abs(half - PLAYER_SPEED * 0.5) < 1, `половина нахилу: ${half}`);
  // 5. Стіна зупиняє, і "прошити" її на повній швидкості не можна
  const wallPoly = rect(1, 40, -50, 44, 50);
  const wall: GameMap = { ...openMap, collisions: [wallPoly], byLevel: new Map([[1, [wallPoly]]]) };
  const p = new Player(1, "t", 0, 0);
  p.inputX = 1; p.inputY = 0;
  for (let i = 0; i < 200; i++) { p.inputAt = Date.now(); stepPlayer(p, wall, Date.now(), 600); }
  assert.ok(p.x < 40, `пройшов крізь стіну, x=${p.x}`);
  assert.ok(!isBlocked(wall, p.x, p.y, 1), "гравець застряг у стіні");
  // 5б. Колізія діє лише на своєму рівні: гравець рівня 2 іде крізь стіну рівня 1
  const ghost = new Player(7, "t", 0, 0); ghost.level = 2; ghost.goodLevel = 2; ghost.inputX = 1; ghost.inputY = 0;
  for (let i = 0; i < 40; i++) { ghost.inputAt = Date.now(); stepPlayer(ghost, wall, Date.now(), 600); }
  assert.ok(ghost.x > 44, `колізія рівня 1 зупинила гравця рівня 2, x=${ghost.x}`);
  // 6. Вихід за межі світу заборонений
  const tiny: GameMap = { ...openMap, bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 } };
  const q = new Player(2, "t", 0, 0); q.inputX = 1; q.inputY = 1;
  for (let i = 0; i < 100; i++) { q.inputAt = Date.now(); stepPlayer(q, tiny, Date.now(), 600); }
  assert.ok(q.x <= 10 && q.y <= 10, "вийшов за межі");
  // 7. Таймаут input: джойстик "завис" — гравець зупиняється
  const r = new Player(3, "t", 0, 0); r.inputX = 1; r.inputAt = Date.now() - 5000;
  stepPlayer(r, openMap, Date.now(), 600);
  assert.equal(r.x, 0);
  // 8. Напрямки
  assert.equal(dirFromVector(0, 1), 0); // S
  assert.equal(dirFromVector(1, 0), 2); // E
  assert.equal(dirFromVector(0, -1), 4); // N
  assert.equal(dirFromVector(-1, 0), 6); // W
  // 9. Переходи між рівнями — нове правило редактора: зона «level -> toLevel», рівень міняється при ВХОДІ в зону, пар не треба.
  //    Шлях гравця проганяємо і через сервер (updateLevel), і через GameCore редактора — рівні мають збігатися на кожному кроці.
  type Z = { id: string; level: number; toLevel: number; box: [number, number, number, number] };
  const runZones = (zones: Z[], path: [number, number][], startLevel = 1): number[] => {
    const srvMap: GameMap = { ...openMap, transitions: zones.map((z) => ({ ...rect(z.level, ...z.box), id: z.id, toLevel: z.toLevel })) };
    const W = G.makeWorld({ layers: [], tiles: {}, placements: [], collisions: zones.map((z) => ({
      id: z.id, shape: "poly", type: "floorTransition", level: z.level, toLevel: z.toLevel,
      pts: [{ x: z.box[0], y: z.box[1] }, { x: z.box[2], y: z.box[1] }, { x: z.box[2], y: z.box[3] }, { x: z.box[0], y: z.box[3] }],
    })) }, {});
    const srv = new Player(8, "t", path[0]![0], path[0]![1]);
    srv.level = startLevel;
    const ed = { x: srv.x, y: srv.y, level: startLevel, zone: null as string | null, zoneFrom: 0 };
    const levels: number[] = [];
    for (const [x, y] of path) {
      srv.x = x; srv.y = y; updateLevel(srv, srvMap);
      ed.x = x; ed.y = y; G.updateLevelByZones(W, ed);
      assert.equal(srv.level, ed.level, `рівень у точці ${x},${y}: сервер ${srv.level}, редактор ${ed.level}`);
      levels.push(srv.level);
    }
    return levels;
  };
  const up = (x: number, y0: number, y1: number): [number, number][] => { const o: [number, number][] = []; for (let y = y0; y >= y1; y -= 3) o.push([x, y]); return o; };
  const down = (x: number, y0: number, y1: number): [number, number][] => { const o: [number, number][] = []; for (let y = y0; y <= y1; y += 3) o.push([x, y]); return o; };
  // а) Одна зона «1 -> 2» без пари: піднявся при вході, і лишився на 2 (виходячи з зони, рівень не повертається).
  const single: Z[] = [{ id: "A", level: 1, toLevel: 2, box: [-20, -40, 20, 0] }];
  const l1 = runZones(single, [...up(0, 20, -60), ...down(0, -60, 20)]);
  assert.equal(l1[0], 1); assert.equal(l1[l1.length - 1], 2, "одна зона без пари має підняти й лишити на 2");
  assert.equal(runZones(single, down(0, -60, 20), 2).every((l) => l === 2), true, "гравець рівня 2 зону «1 -> 2» ігнорує");
  // б) Старі пари («1 -> 2» і впритик «2 -> 1») працюють без «гойдання»: вгору, назад униз, збоку.
  const pair: Z[] = [{ id: "A", level: 1, toLevel: 2, box: [-20, -40, 20, 0] }, { id: "B", level: 2, toLevel: 1, box: [-20, -80, 20, -40] }];
  const lp = runZones(pair, [...up(0, 20, -120), ...down(0, -120, 20), ...up(30, -10, -60), ...down(0, -60, 20)]);
  assert.ok(lp.includes(2) && lp.includes(1));
  // в) Ланцюг накладених зон 1 -> 2 -> 3 проходиться вільно; назад — окремі зони 3 -> 2, 2 -> 1 (не пінг-понг).
  const chain: Z[] = [
    { id: "C12", level: 1, toLevel: 2, box: [-20, -40, 20, 0] }, { id: "C23", level: 2, toLevel: 3, box: [-20, -60, 20, -20] },
    { id: "D32", level: 3, toLevel: 2, box: [60, -60, 100, -20] }, { id: "D21", level: 2, toLevel: 1, box: [60, -40, 100, 0] },
  ];
  const lc = runZones(chain, [...up(0, 20, -80), ...down(-30, -80, 20), ...[[40, 10], [80, 10], [80, -10], [80, -30], [80, -50], [80, -70], [80, -30], [80, 10]] as [number, number][]]);
  assert.ok(lc.includes(3), "ланцюг 1 -> 2 -> 3 має дійти до рівня 3");
  // г) Зони, що ПОВНІСТЮ накладаються і ведуть одна в одну («1 -> 2» і «2 -> 1»): без пінг-понгу, поки не вийшов з обох.
  const same: Z[] = [{ id: "X", level: 1, toLevel: 2, box: [-20, -40, 20, 0] }, { id: "Y", level: 2, toLevel: 1, box: [-20, -40, 20, 0] }];
  const ls = runZones(same, [...up(0, 20, -20), [0, -21], [0, -22], [0, -23], [0, -24], ...down(0, -24, 20)]);
  const entered = ls.findIndex((l) => l === 2);
  assert.ok(entered >= 0, "увійшов у X — рівень 2");
  assert.ok(ls.slice(entered).slice(0, 8).every((l) => l === 2), "на накладених зонах рівень не гойдається туди-сюди");
  // 11. Застряг ВСЕРЕДИНІ колізії — його виштовхує на вільне місце (раніше назавжди застрягав)
  const blob = rect(1, -30, -30, 30, 30);
  const blobMap: GameMap = { ...openMap, collisions: [blob], byLevel: new Map([[1, [blob]]]) };
  const e = new Player(6, "t", 5, 3);
  stepPlayer(e, blobMap, Date.now(), 600); // навіть без руху
  assert.ok(!isBlocked(blobMap, e.x, e.y, 1), `лишився в колізії: ${e.x},${e.y}`);
  console.log("movement: OK");
}
