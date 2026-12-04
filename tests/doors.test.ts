// Тести дверей: колізія з кадрів, стан дверей на сервері (відчинити/зачинити, відстань, поверх), відсування гравця,
// збереження стану між перезапусками.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DOOR_REACH } from "../shared/constants.js";
import { isBlocked } from "../server/game/Collision.js";
import { loadDoorState, saveDoorState } from "../server/game/DoorStore.js";
import { Player } from "../server/game/Player.js";
import { World } from "../server/game/World.js";
import type { Door, GameMap, Poly } from "../server/map/MapLoader.js";
// @ts-expect-error: збірка карти — звичайний .mjs без типів
import { frameWorldPolys, doorCenter } from "../scripts/lib/doors.mjs";

function poly(floor: number, pts: [number, number][]): Poly {
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return { floor, pts: pts.flat(), minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}
/** Двері: закриті — смуга впоперек проходу x -4..4, y -30..30 (по центру 0,0); відчинені — смуга збоку x 20..28. */
function makeDoor(id: string, floor = 1): Door {
  return { id, floor, cx: 0, cy: 0, isOpen: false,
    closed: poly(floor, [[-4, -30], [4, -30], [4, 30], [-4, 30]]),
    open: poly(floor, [[20, -30], [28, -30], [28, 30], [20, 30]]) };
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
  assert.equal(w2.setDoor(far, "d2", true), false, "далеко — не відчиниш");
  assert.equal(w2.setDoor(upstairs, "d2", true), false, "з іншого поверху — не відчиниш");
  assert.equal(w2.setDoor(near, "nope", true), false, "невідомі двері ігноруються");
  assert.equal(w2.setDoor(near, "d2", true), true, "поряд — відчиняється");
  assert.equal(d2.isOpen, true); assert.equal(changes, 1);
  assert.equal(w2.setDoor(near, "d2", true), false, "вже відчинені — нічого не змінюється, розсилки нема");
  assert.equal(changes, 1);
  assert.deepEqual(w2.doorsMessage(), { t: "doors", open: ["d2"] }, "клієнтам іде список відчинених");

  // 4. Зачинити не можна, поки в проході хтось стоїть (мовчки); коли пішов — зачиняється
  const blocker = player(w2, 0, 0);
  assert.equal(w2.setDoor(near, "d2", false), false, "у проході гравець — двері лишаються відчиненими");
  assert.equal(d2.isOpen, true);
  blocker.x = 60;
  assert.equal(w2.setDoor(near, "d2", false), true, "прохід вільний — зачиняються");
  assert.equal(d2.isOpen, false);

  // 5. Відчиняючись, двері злегка відсувають того, хто стоїть там, де постане стулка; вільні точки не чіпають
  const standing = player(w2, 24, 0), bystander = player(w2, 100, 0);
  assert.equal(isBlocked(w2.map, 24, 0, 1), false, "поки зачинені, там вільно");
  assert.equal(w2.setDoor(near, "d2", true), true);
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

  console.log("doors: OK");
}
