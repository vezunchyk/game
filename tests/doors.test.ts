// Тести дверей: колізія з кадрів, стан дверей на сервері (відчинити/зачинити, відстань, поверх), відсування гравця,
// збереження стану між перезапусками.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DOOR_COOLDOWN_MS, DOOR_REACH } from "../shared/constants.js";
import { isBlocked, polysBlockFoot } from "../server/game/Collision.js";
import { loadDoorState, saveDoorState } from "../server/game/DoorStore.js";
import { Player } from "../server/game/Player.js";
import { World } from "../server/game/World.js";
import type { Door, GameMap, Poly } from "../server/map/MapLoader.js";
// @ts-expect-error: збірка карти — звичайний .mjs без типів
import { frameWorldPolys, doorCenter, shapeToPts } from "../scripts/lib/doors.mjs";

function poly(floor: number, pts: [number, number][]): Poly {
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return { floor, pts: pts.flat(), minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}
/** Двері: закриті — смуга впоперек проходу x -4..4, y -30..30 (по центру 0,0); відчинені — смуга збоку x 20..28. */
function makeDoor(id: string, floor = 1): Door {
  return { id, floor, cx: 0, cy: 0, isOpen: false, lastToggleAt: 0,
    closed: [poly(floor, [[-4, -30], [4, -30], [4, 30], [-4, 30]])],
    open: [poly(floor, [[20, -30], [28, -30], [28, 30], [20, 30]])] };
}
function makeMap(doors: Door[]): GameMap {
  const doorsByFloor = new Map<number, Door[]>();
  for (const d of doors) { if (!doorsByFloor.has(d.floor)) doorsByFloor.set(d.floor, []); doorsByFloor.get(d.floor)!.push(d); }
  return { name: "t", bounds: { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }, collisions: [], byFloor: new Map(), transitions: [], stairs: [], floorMask: [], spawns: [],
    doors, doorsById: new Map(doors.map((d) => [d.id, d])), doorsByFloor };
}
function player(world: World, x: number, y: number, floor = 1): Player {
  const p = world.addPlayer("p" + world.players.size, x, y); p.x = x; p.y = y; p.floor = floor; return p;
}

export function run(): void {
  // 1. Колізія й pivot кадру з редактора: точки в пікселях ЛИСТА кадрів, у кожного кадру свій pivot, якір один.
  const f0 = { x: 0, w: 20, pivotX: 0.5, pivotY: 1, collisions: [{ shape: "poly", pts: [{ x: 2, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 25 }, { x: 2, y: 25 }] }] };
  const f1 = { x: 20, w: 20, pivotX: 0.25, pivotY: 0.5, collisions: [{ shape: "poly", pts: [{ x: 30, y: 4 }, { x: 38, y: 4 }, { x: 38, y: 19 }, { x: 30, y: 19 }] }] };
  const xs = (a: [number, number][]) => [Math.min(...a.map((q) => q[0])), Math.max(...a.map((q) => q[0]))];
  const ys = (a: [number, number][]) => [Math.min(...a.map((q) => q[1])), Math.max(...a.map((q) => q[1]))];
  const closed = frameWorldPolys(f0, 30, 100, 200, false, false)[0] as [number, number][];
  const open = frameWorldPolys(f1, 30, 100, 200, false, false)[0] as [number, number][];
  assert.deepEqual(xs(closed), [92, 100], "кадр 1: світова точка = якір + (піксель - pivot кадру)");
  assert.deepEqual(ys(closed), [180, 195]);
  assert.deepEqual(xs(open), [105, 113], "кадр 2: від кадру віднімається і його зсув у листі (x = 20), і його власний pivot");
  assert.deepEqual(ys(open), [189, 204]);
  assert.deepEqual(xs(frameWorldPolys(f0, 30, 100, 200, true, false)[0] as [number, number][]), [100, 108], "віддзеркалення навколо якоря");
  assert.deepEqual(ys(frameWorldPolys(f0, 30, 100, 200, false, true)[0] as [number, number][]), [205, 220]);
  assert.deepEqual(xs(frameWorldPolys({ ...f0, pivotX: undefined }, 30, 100, 200, false, false, { x: 0.25, y: 1 })[0] as [number, number][]), [97, 105], "кадр без pivot бере pivot за замовчуванням");
  assert.deepEqual(frameWorldPolys({ ...f0, collisions: [] }, 30, 0, 0, false, false), [], "кадр без колізії — порожньо");

  assert.deepEqual(doorCenter([[-1121, -1720], [-1087, -1704], [-1087, -1647], [-1121, -1663]]), [-1104, -1655], "кнопка дверей міряється від середини нижнього краю колізії");

  // 2. isBlocked: закриті блокують у своєму місці, відчинені — у своєму; на іншому поверсі не діють
  const door = makeDoor("d1"); const map = makeMap([door]);
  assert.equal(isBlocked(map, 0, 0, 1), true, "закриті двері блокують прохід");
  assert.equal(isBlocked(map, 24, 0, 1), false, "закриті: збоку вільно");
  door.isOpen = true;
  assert.equal(isBlocked(map, 0, 0, 1), false, "відчинені: прохід вільний");
  assert.equal(isBlocked(map, 24, 0, 1), true, "відчинені: стулка збоку блокує");
  assert.equal(isBlocked(map, 24, 0, 2), false, "двері діють лише на своєму поверсі");

  // 3. Відчинити/зачинити: відстань, поверх, стан спільний
  const d2 = makeDoor("d2"); const w2 = new World(makeMap([d2])); let changes = 0; w2.onDoorsChanged = () => changes++;
  const near = player(w2, 30, 0), far = player(w2, 30 + DOOR_REACH + 40, 0), upstairs = player(w2, 10, 0, 2);
  assert.equal(w2.setDoor(far, "d2", true, 2000), false, "далеко — не відчиниш");
  assert.equal(w2.setDoor(upstairs, "d2", true, 3000), false, "з іншого поверху — не відчиниш");
  assert.equal(w2.setDoor(near, "nope", true, 4000), false, "невідомі двері ігноруються");
  assert.equal(w2.setDoor(near, "d2", true, 5000), true, "поряд — відчиняється");
  assert.equal(d2.isOpen, true); assert.equal(changes, 1);
  assert.equal(w2.setDoor(near, "d2", true, 6000), false, "вже відчинені — нічого не змінюється, розсилки нема");
  assert.equal(changes, 1);
  assert.deepEqual(w2.doorsMessage(), { t: "doors", open: ["d2"] }, "клієнтам іде список відчинених");

  // 4. Зачинити не можна, поки в проході хтось стоїть (мовчки); коли пішов — зачиняється
  const blocker = player(w2, 0, 0);
  assert.equal(w2.setDoor(near, "d2", false, 7000), false, "у проході гравець — двері лишаються відчиненими");
  assert.equal(d2.isOpen, true);
  blocker.x = 60;
  assert.equal(w2.setDoor(near, "d2", false, 8000), true, "прохід вільний — зачиняються");
  assert.equal(d2.isOpen, false);

  // 5. Відчиняючись, двері злегка відсувають того, хто стоїть там, де постане стулка; вільні точки не чіпають
  const standing = player(w2, 24, 0), bystander = player(w2, 100, 0);
  assert.equal(isBlocked(w2.map, 24, 0, 1), false, "поки зачинені, там вільно");
  assert.equal(w2.setDoor(near, "d2", true, 9000), true);
  assert.equal(isBlocked(w2.map, standing.x, standing.y, 1), false, "гравця відсунуло з-під стулки");
  assert.ok(Math.hypot(standing.x - 24, (standing.y - 0) * 2) <= 44, `відсунуло легенько (${standing.x.toFixed(1)},${standing.y.toFixed(1)})`);
  assert.equal(bystander.x, 100); assert.equal(bystander.y, 0);

  // 6. Стан між перезапусками: файл, зіпсований файл, двері, яких уже нема
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doors-")); const file = path.join(dir, "sub", "doors.json");
  const mapA = makeMap([makeDoor("a"), makeDoor("b"), makeDoor("c")]); mapA.doorsById.get("b")!.isOpen = true;
  saveDoorState(mapA, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { open: ["b"] });
  const mapB = makeMap([makeDoor("a"), makeDoor("b"), makeDoor("x")]);
  assert.equal(loadDoorState(mapB, file), 1); assert.equal(mapB.doorsById.get("b")!.isOpen, true); assert.equal(mapB.doorsById.get("a")!.isOpen, false);
  fs.writeFileSync(file, "{ це не json");
  const mapC = makeMap([makeDoor("a")]); assert.equal(loadDoorState(mapC, file), 0, "зіпсований файл не валить сервер");
  assert.equal(loadDoorState(mapC, path.join(dir, "нема.json")), 0, "нема файлу — усі двері зачинені");
  fs.rmSync(dir, { recursive: true, force: true });

  // 7. Центр дверей — середина нижнього краю колізії (колізію не змінюємо, читаємо як є).
  assert.deepEqual(doorCenter([[[-1121, -1720], [-1087, -1704], [-1087, -1647], [-1121, -1663]]]), [-1104, -1655], "список багатокутників");

  // 8. Форми редактора: rect і circle теж стають колізією; тригер (type != solid) — ні; кілька форм кадру — усі
  assert.deepEqual(shapeToPts({ shape: "rect", x0: 0, y0: 0, x1: 4, y1: 2 }), [[0, 0], [4, 0], [4, 2], [0, 2]]);
  assert.equal(shapeToPts({ shape: "circle", x: 10, y: 10, r: 5 })!.length, 16);
  assert.equal(shapeToPts({ shape: "rect", x0: 0, y0: 0, x1: 4, y1: 2, type: "trigger" }), null, "несуцільна форма — не перешкода");
  const multi = frameWorldPolys({ x: 0, w: 20, pivotX: 0.5, pivotY: 1, collisions: [
    { shape: "rect", x0: 0, y0: 10, x1: 5, y1: 12 }, { shape: "circle", x: 15, y: 10, r: 3 }, { shape: "poly", pts: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 4 }] } ] }, 20, 100, 200, false, false);
  assert.equal(multi.length, 3, "rect + circle + poly = три багатокутники");

  // 9. Двері з кількох форм: блокує кожна; нова карта читається і зі старого формату (один багатокутник)
  const two = makeDoor("two"); two.closed.push(poly(1, [[40, -4], [48, -4], [48, 4], [40, 4]]));
  assert.equal(polysBlockFoot(two.closed, 44, 0), true, "друга форма теж блокує");
  assert.equal(polysBlockFoot(two.closed, 0, 0), true);
  assert.equal(polysBlockFoot(two.closed, 20, 0), false);

  // 10. Не смикати: після зміни стану DOOR_COOLDOWN_MS нічого не змінюється
  const d3 = makeDoor("d3"); const w3 = new World(makeMap([d3])); const who = player(w3, 30, 0);
  assert.equal(w3.setDoor(who, "d3", true, 5000), true);
  assert.equal(w3.setDoor(who, "d3", false, 5000 + DOOR_COOLDOWN_MS - 1), false, "занадто швидко — ігнорується");
  assert.equal(d3.isOpen, true);
  assert.equal(w3.setDoor(who, "d3", false, 5000 + DOOR_COOLDOWN_MS), true, "після паузи — можна");

  // 11. Відсування не жбурляє крізь стіну: стулка x 20..28, гравець під нею на x=26, за тонкою стіною (x 36..38) зі сходу вільно.
  //     Найближче вільне місце — зі сходу (x=34, за стіною, 8 px), але шлях туди крізь стіну; тож гравця відсувають на захід (~12 px).
  const d4 = makeDoor("d4");
  const wallMap = makeMap([d4]);
  wallMap.byFloor.set(1, [poly(1, [[36, -200], [38, -200], [38, 200], [36, 200]])]);
  const w4 = new World(wallMap); const opener = player(w4, 0, 0); const under = player(w4, 26, 0);
  assert.equal(w4.setDoor(opener, "d4", true, 9000), true);
  assert.ok(under.x < 20, `гравця відсунуло на свій бік стіни, не крізь неї (${under.x.toFixed(1)})`);
  assert.equal(isBlocked(w4.map, under.x, under.y, 1), false, "і він стоїть на вільному місці");

  console.log("doors: OK");
}
