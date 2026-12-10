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
  // 9. Переходи між рівнями — як у редакторі: пара зон «1 -> 2» (A) і впритик «2 -> 1» (B).
  //    Шлях гравця проганяємо і через сервер (updateLevel), і через GameCore редактора — рівні мають збігатися на кожному кроці.
  const zA: Transition = { ...rect(1, -20, -40, 20, 0), id: "A", toLevel: 2 };
  const zB: Transition = { ...rect(2, -20, -80, 20, -40), id: "B", toLevel: 1 };
  const zMap: GameMap = { ...openMap, transitions: [zA, zB] };
  const W = G.makeWorld({ layers: [], tiles: {}, placements: [], collisions: [
    { id: "A", shape: "poly", type: "floorTransition", level: 1, toLevel: 2, pts: [{ x: -20, y: -40 }, { x: 20, y: -40 }, { x: 20, y: 0 }, { x: -20, y: 0 }] },
    { id: "B", shape: "poly", type: "floorTransition", level: 2, toLevel: 1, pts: [{ x: -20, y: -80 }, { x: 20, y: -80 }, { x: 20, y: -40 }, { x: -20, y: -40 }] },
  ] }, {});
  const path: [number, number][] = [];
  for (let y = 20; y >= -120; y -= 3) path.push([0, y]);          // вгору крізь обидві зони
  for (let y = -120; y <= 20; y += 3) path.push([0, y]);          // і назад униз
  for (let y = -10; y >= -60; y -= 3) path.push([30 + 0 * y, y]); // збоку, поза зонами
  for (let x = 30; x >= 0; x -= 3) path.push([x, -60]);           // зайти в B збоку
  for (let y = -60; y <= 20; y += 3) path.push([0, y]);
  const srv = new Player(8, "t", 0, 20);
  const ed = { x: 0, y: 20, level: 1, zone: null as string | null };
  const levels: number[] = [];
  for (const [x, y] of path) {
    srv.x = x; srv.y = y; updateLevel(srv, zMap);
    ed.x = x; ed.y = y; G.updateLevelByZones(W, ed);
    assert.equal(srv.level, ed.level, `рівень у точці ${x},${y}: сервер ${srv.level}, редактор ${ed.level}`);
    levels.push(srv.level);
  }
  assert.ok(levels.includes(2) && levels[levels.length - 1] === 1, "піднявся на рівень 2 і спустився на 1");
  // 10. Маска підлоги: на рівні з плитами — лише на плитах і в зоні переходу свого рівня; на рівні без плит — скрізь
  const masked: GameMap = { ...zMap, floorMask: [{ level: 2, cx: 0, cy: -150, hw: 64, hh: 16.5 }] };
  assert.ok(!isBlocked(masked, 0, -150, 2), "на плиті рівня 2 можна");
  assert.ok(!isBlocked(masked, 0, -60, 2), "у зоні переходу рівня 2 (верх сходів) можна");
  assert.ok(isBlocked(masked, 300, 300, 2), "поза плитою рівня 2 не можна");
  assert.ok(!isBlocked(masked, 300, 300, 1), "рівень 1 без плит — можна скрізь");
  // 11. Застряг ВСЕРЕДИНІ колізії — його виштовхує на вільне місце (раніше назавжди застрягав)
  const blob = rect(1, -30, -30, 30, 30);
  const blobMap: GameMap = { ...openMap, collisions: [blob], byLevel: new Map([[1, [blob]]]) };
  const e = new Player(6, "t", 5, 3);
  stepPlayer(e, blobMap, Date.now(), 600); // навіть без руху
  assert.ok(!isBlocked(blobMap, e.x, e.y, 1), `лишився в колізії: ${e.x},${e.y}`);
  console.log("movement: OK");
}
