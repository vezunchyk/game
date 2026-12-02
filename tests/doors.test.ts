// Тести дверей: колізія з кадрів, стан дверей на сервері (відчинити/зачинити, відстань, поверх), відсування гравця,
// збереження стану між перезапусками.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DOOR_REACH } from "../shared/constants.js";
import { isBlocked } from "../server/game/Collision.js";
import { loadDoorState, saveDoorState } from "../server/game/DoorStore.js";
import { Player } from "../server/game/Player.js";
import { World } from "../server/game/World.js";
import type { Door, GameMap, Poly } from "../server/map/MapLoader.js";
// @ts-expect-error: збірка карти — звичайний .mjs без типів
import { doorFramePoly } from "../scripts/lib/doors.mjs";
// @ts-expect-error
import { decodePng } from "../scripts/lib/png.mjs";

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

// --- крихітний PNG (RGBA) для перевірки колізії з кадрів ---
function png(w: number, h: number, opaque: (x: number, y: number) => boolean): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = 90; raw[o + 1] = 60; raw[o + 2] = 40; raw[o + 3] = opaque(x, y) ? 255 : 0; }
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function run(): void {
  // 1. Колізія з кадрів: лист 40x30 = два кадри 20x30. Кадр 1: стулка в лівій половині (рядки 10..24), кадр 2: у правій (рядки 4..18).
  const sheet = decodePng(png(40, 30, (x, y) => (x < 20 ? x >= 2 && x < 10 && y >= 10 && y < 25 : x >= 30 && x < 38 && y >= 4 && y < 19)));
  const closed = doorFramePoly(sheet, 20, 0, 100, 200, false, false, 6) as [number, number][];
  const open = doorFramePoly(sheet, 20, 1, 100, 200, false, false, 6) as [number, number][];
  assert.ok(closed && open, "обидва кадри дають багатокутник");
  const xs = (a: [number, number][]) => [Math.min(...a.map((q) => q[0])), Math.max(...a.map((q) => q[0]))];
  const ys = (a: [number, number][]) => [Math.min(...a.map((q) => q[1])), Math.max(...a.map((q) => q[1]))];
  assert.deepEqual(xs(closed), [102.5, 109.5], "закриті: по x лише там, де є піксели (пусте місце кадру не рахується)");
  assert.deepEqual(ys(closed), [200 + 25 - 6, 200 + 25], "колізія — смуга T=6 над НИЗОМ силуету (рядок 25), а не вся висота стулки");
  assert.deepEqual(xs(open), [110.5, 117.5], "відчинені: беруться з другого кадру листа, а не з першого");
  const flipped = doorFramePoly(sheet, 20, 0, 100, 200, true, false, 6) as [number, number][];
  assert.deepEqual(xs(flipped), [100 + (20 - 9.5), 100 + (20 - 2.5)], "віддзеркалені двері: колізія віддзеркалюється разом з картинкою");
  assert.equal(doorFramePoly(decodePng(png(40, 30, () => false)), 20, 0, 0, 0, false, false), null, "порожній кадр — без колізії");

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
