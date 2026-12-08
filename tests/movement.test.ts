// Тести руху: швидкість, діагоналі, захист від читів (сервер) + стіни, сходи і застрягання (ядро core/movement.js).
import assert from "node:assert/strict";
import { PLAYER_SPEED, TICK_RATE } from "../shared/constants.js";
import type { CoreCollision } from "../shared/core.js";
import { isBlocked } from "../server/game/Collision.js";
import { dirFromVector, sanitizeInput, stepPlayer } from "../server/game/Movement.js";
import { Player } from "../server/game/Player.js";
import { buildMap, type GameMap } from "../server/map/MapLoader.js";

const pts = (a: [number, number][]) => a.map(([x, y]) => ({ x, y }));
const solid = (floor: number, x0: number, y0: number, x1: number, y1: number): CoreCollision =>
  ({ shape: "poly", type: "solid", onFloor: floor, pts: pts([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) });
let zoneN = 0;
const zone = (floor: number, to: number, x0: number, y0: number, x1: number, y1: number): CoreCollision =>
  ({ id: "z" + ++zoneN, shape: "poly", type: "floorTransition", onFloor: floor, fromFloor: floor, toFloor: to, pts: pts([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) });
export const mapOf = (collisions: CoreCollision[] = [], b = 5000): GameMap =>
  buildMap({ name: "t", bounds: { minX: -b, minY: -b, maxX: b, maxY: b }, collisions });

const run1s = (p: Player, map: GameMap, ix: number, iy: number, ticks = TICK_RATE) => {
  const s = sanitizeInput(ix, iy);
  p.inputX = s.x; p.inputY = s.y;
  for (let i = 0; i < ticks; i++) { p.inputAt = Date.now(); stepPlayer(p, map, Date.now(), 600); }
};

export function run(): void {
  const open = mapOf();
  // 1. Швидкість однакова в усіх 16 напрямках (немає "подвійної" діагоналі)
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2, p = new Player(1, "t", 0, 0);
    run1s(p, open, Math.cos(ang), Math.sin(ang));
    const d = Math.hypot(p.x, p.y);
    assert.ok(Math.abs(d - PLAYER_SPEED) < 1, `напрямок ${a}: пройдено ${d.toFixed(2)}, очікувалось ${PLAYER_SPEED}`);
  }
  // 2. Читерський вектор обрізається; сміття = стоїмо; половина нахилу = половина швидкості
  const c = new Player(1, "t", 0, 0); run1s(c, open, 1000, 1000);
  assert.ok(Math.abs(Math.hypot(c.x, c.y) - PLAYER_SPEED) < 1, "читерський вектор");
  assert.deepEqual(sanitizeInput(NaN, Infinity), { x: 0, y: 0 });
  assert.deepEqual(sanitizeInput("5", {}), { x: 0, y: 0 });
  const h = new Player(1, "t", 0, 0); run1s(h, open, 0.5, 0);
  assert.ok(Math.abs(h.x - PLAYER_SPEED * 0.5) < 1, `половина нахилу: ${h.x}`);
  // 3. Стіна (колізія з редактора) зупиняє на повній швидкості; з колізіями ядро округлює до пікселя, але слабкий нахил не губиться
  const wallMap = mapOf([solid(1, 60, -80, 64, 80)]);
  const p = new Player(1, "t", 0, 0); run1s(p, wallMap, 1, 0, 200);
  assert.ok(p.x < 60, `пройшов крізь стіну, x=${p.x}`);
  assert.ok(!isBlocked(wallMap, p.x, p.y, 1), "гравець застряг у стіні");
  const t = new Player(1, "t", -200, 0); run1s(t, wallMap, 1, 0.15, TICK_RATE);
  assert.ok(t.y > 5, `слабкий нахил у колізіях не мав губитись: y=${t.y}`);
  // 4. Слизгання вздовж стіни: тиснемо в діагональ — по стіні йдемо
  const sl = new Player(1, "t", 40, 0); run1s(sl, wallMap, 1, 1, 20);
  assert.ok(sl.y > 20, `не ковзає вздовж стіни: y=${sl.y}`);
  // 5. Межі світу
  const tiny = mapOf([], 10); const q = new Player(2, "t", 0, 0); run1s(q, tiny, 1, 1, 100);
  assert.ok(q.x <= 10 && q.y <= 10, "вийшов за межі");
  // 6. Таймаут input
  const r = new Player(3, "t", 0, 0); r.inputX = 1; r.inputAt = Date.now() - 5000; stepPlayer(r, open, Date.now(), 600);
  assert.equal(r.x, 0);
  // 7. Напрямки
  assert.equal(dirFromVector(0, 1), 0); assert.equal(dirFromVector(1, 0), 2); assert.equal(dirFromVector(0, -1), 4); assert.equal(dirFromVector(-1, 0), 6);

  // 8. Поверхи: дві зони, що торкаються (знизу — «на поверх 2», зверху — «на поверх 1»). Увійшов у верхню зону зі своєї — поверх змінився;
  //    колізія поверху 2 діє лише на ньому, колізія поверху 1 — лише на ньому.
  const st = mapOf([zone(1, 2, -20, -10, 20, 10), zone(2, 1, -20, -50, 20, -10), solid(1, -200, -30, 200, -25), solid(2, -200, -90, 200, -85)]);
  const u = new Player(4, "t", 0, 5);
  run1s(u, st, 0, -1, 50);
  assert.equal(u.floor, 2, "піднявся на поверх 2");
  assert.ok(u.y < -30, `колізія поверху 1 не має діяти на поверсі 2, y=${u.y}`);
  assert.ok(u.y > -90, `колізія поверху 2 зупиняє на поверсі 2, y=${u.y}`);
  const back = new Player(5, "t", 0, -60); back.floor = 2; run1s(back, st, 0, 1, 60);
  assert.equal(back.floor, 1, "спустився на поверх 1");
  // Повз зону збоку — поверх не міняється
  const side = new Player(6, "t", 100, 0); run1s(side, st, -1, 0, 20);
  assert.equal(side.floor, 1);

  // 9. Застряг ВСЕРЕДИНІ колізії — ядро дає вийти (раніше назавжди застрягав)
  const blobMap = mapOf([solid(1, -30, -30, 30, 30)]);
  const e = new Player(7, "t", 5, 3);
  run1s(e, blobMap, 1, 0, 40);
  assert.ok(!isBlocked(blobMap, e.x, e.y, 1), `лишився в колізії: ${e.x},${e.y}`);
  console.log("movement: OK");
}
