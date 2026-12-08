// Тести дверей: збірка з експорту редактора (кадрові pivot, frameCollisions, зона «двері»), колізія кадрів через ядро, стан дверей на сервері
// (відчинити/зачинити, відстань, поверх), зона: заборона зачиняти і виштовхування, збереження стану між перезапусками.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DOOR_REACH } from "../shared/constants.js";
import type { CoreCollision } from "../shared/core.js";
import { footInShapes, isBlocked } from "../server/game/Collision.js";
import { loadDoorState, saveDoorState } from "../server/game/DoorStore.js";
import { Player } from "../server/game/Player.js";
import { World } from "../server/game/World.js";
import { buildMap, loadMap, type GameMap } from "../server/map/MapLoader.js";

const pts = (a: [number, number][]) => a.map(([x, y]) => ({ x, y }));
const rectPts = (x0: number, y0: number, x1: number, y1: number) => pts([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const wallOf = (floor: number, x0: number, y0: number, x1: number, y1: number): CoreCollision => ({ shape: "poly", type: "solid", onFloor: floor, pts: rectPts(x0, y0, x1, y1) });

/**
 * Двері по центру (0,0). Закриті (кадр 1) — смуга впоперек проходу x -4..4, y -30..30; відчинені (кадр 2) — дві смуги збоку (x 20..28 і 22..26);
 * зона — прямокутник x -12..32, y -34..34 (ширший за обидві колізії).
 */
function makeMap(ids: string[], walls: CoreCollision[] = [], bounds = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 }, floor = 1): GameMap {
  const fc: any[] = [];
  for (const id of ids) {
    fc.push({ id: id + "c", shape: "poly", placementId: id, frame: 0, pts: rectPts(-4, -30, 4, 30) });
    fc.push({ id: id + "o1", shape: "poly", placementId: id, frame: 1, pts: rectPts(20, -30, 28, 30) });
    fc.push({ id: id + "o2", shape: "poly", placementId: id, frame: 1, pts: rectPts(22, -30, 26, 30) });
  }
  return buildMap({
    name: "t", bounds, collisions: walls, frameCollisions: fc,
    placements: ids.map((id) => ({ id, tileId: "t", x: 0, y: 0, floor })), tiles: { t: { frames: [{}, {}] } },
    doors: ids.map((id) => ({ id, floor, cx: 0, cy: 0, zone: [rectPts(-12, -34, 32, 34)] })),
  });
}
function player(world: World, x: number, y: number, floor = 1): Player {
  const p = world.addPlayer("p" + world.players.size, x, y); p.x = x; p.y = y; p.floor = floor; return p;
}

// --- крихітний PNG (RGBA) для тайла дверей у тесті збірки ---
function png(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = 90; raw[o + 1] = 60; raw[o + 2] = 40; raw[o + 3] = 255; }
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Збирає мінімальний експорт редактора з одними дверима через scripts/build-map.mjs (у тимчасовій папці) і читає результат. */
function buildFixture(withZone: boolean): { server: any; client: any; warnings: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doorbuild-"));
  const raw = {
    version: 5, name: "fixture", cellSize: 64, gridType: "isoPixel", tileFolders: [], layers: [], spawns: [], collisions: [],
    tiles: {
      t1: {
        name: "двері", tag: "Двері", animFrames: 2, animFrameMs: 150,
        dataURL: "data:image/png;base64," + png(40, 30).toString("base64"),
        pivotX: 0.5, pivotY: 0.5, // pivot тайла ІГНОРУЄТЬСЯ: у кожного кадру свій
        frames: [{ x: 0, w: 20, pivotX: 0.5, pivotY: 1, collisions: [] }, { x: 20, w: 20, pivotX: 0.25, pivotY: 0.9, collisions: [] }],
      },
    },
    placements: [{ id: "p1", tileId: "t1", x: 100, y: 200, z: 0, layerId: "l" }],
    frameCollisions: [
      { shape: "poly", id: "fc1", placementId: "p1", tileId: "t1", frame: 0, pts: pts([[96, 190], [104, 190], [104, 200], [96, 200]]) },
      { shape: "poly", id: "fc2", placementId: "p1", tileId: "t1", frame: 1, pts: pts([[110, 190], [118, 190], [118, 200], [110, 200]]) },
      { shape: "poly", id: "fc3", placementId: "p1", tileId: "t1", frame: 1, pts: pts([[112, 190], [116, 190], [116, 200], [112, 200]]) },
    ],
    areas: [
      { id: "a1", name: "двері", shape: "poly", pts: pts([[90, 185], [125, 185], [125, 205], [90, 205]]) },
      { id: "a2", name: "двері", shape: "poly", pts: pts([[500, 500], [510, 500], [510, 510], [500, 510]]) }, // далеко від дверей — до них не належить
      { id: "a3", name: "інше", shape: "poly", pts: pts([[0, 0], [400, 0], [400, 400], [0, 400]]) }, // не «двері» — ігнорується
    ].slice(0, withZone ? 3 : 0),
  };
  const file = path.join(dir, "map.json");
  fs.writeFileSync(file, JSON.stringify(raw));
  const r = spawnSync(process.execPath, [path.resolve("scripts/build-map.mjs"), file], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, "збірка пройшла: " + r.stderr + r.stdout);
  const server = JSON.parse(fs.readFileSync(path.join(dir, "data/server-map.json"), "utf8"));
  const client = JSON.parse(fs.readFileSync(path.join(dir, "public/assets/map.json"), "utf8"));
  fs.rmSync(dir, { recursive: true, force: true });
  return { server, client, warnings: r.stdout };
}

export function run(): void {
  // 1. Збірка: колізії кадрів і зона беруться з редактора, pivot кадрів їде в ядро як є
  {
    const { server, client } = buildFixture(true);
    assert.equal(server.doors.length, 1);
    const d = server.doors[0];
    const frame = (n: number) => server.frameCollisions.filter((c: any) => c.placementId === "p1" && c.frame === n);
    assert.equal(frame(0).length, 1, "кадр 1 = закриті"); assert.deepEqual(frame(0)[0].pts[0], { x: 96, y: 190 });
    assert.equal(frame(1).length, 2, "у кадрі 2 два багатокутники — беруться обидва");
    assert.equal(d.zone.length, 1, "зона — лише область «двері», що перетинає колізію дверей");
    assert.deepEqual(d.zone[0][0], { x: 90, y: 185 });
    assert.deepEqual([d.cx, d.cy], [100, 195], "центр — середнє вершин закритих");
    const t = client.project.tiles.t1;
    assert.deepEqual(t.frames.map((f: any) => [f.x, f.w, f.pivotX, f.pivotY]), [[0, 20, 0.5, 1], [20, 20, 0.25, 0.9]], "кадри з власним pivot — як у редакторі");
    assert.deepEqual([t.w, t.h], [40, 30], "розмір картинки для ядра");
    assert.deepEqual(client.doors, [{ id: "p1", floor: 1, cx: 100, cy: 195 }]);
    assert.equal(client.format, 9);
    const { warnings } = buildFixture(false);
    assert.ok(warnings.includes("зону побудовано автоматично"), "без області «двері» — запасна зона й попередження");
    const auto = buildFixture(false).server.doors[0];
    const xs = auto.zone[0].map((q: any) => q.x), ys = auto.zone[0].map((q: any) => q.y);
    assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [96 - 6, 118 + 6, 190 - 3, 200 + 3], "запасна зона: оболонка колізій обох кадрів + запас на ноги");
    // сервер читає цей файл
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doorload-")); const f = path.join(dir, "s.json");
    fs.writeFileSync(f, JSON.stringify(server));
    const m = loadMap(f);
    assert.equal(m.doors[0]!.closed.length, 1); assert.equal(m.doors[0]!.open.length, 2); assert.equal(m.doors[0]!.zone.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 2. isBlocked: закриті блокують у своєму місці, відчинені — у своєму (всі багатокутники кадру); на іншому поверсі не діють
  const map = makeMap(["d1"]); const door = map.doors[0]!;
  assert.equal(isBlocked(map, 0, 0, 1), true, "закриті двері блокують прохід");
  assert.equal(isBlocked(map, 24, 0, 1), false, "закриті: збоку вільно (зона сама нікого не блокує)");
  door.isOpen = true;
  assert.equal(isBlocked(map, 0, 0, 1), false, "відчинені: прохід вільний");
  assert.equal(isBlocked(map, 24, 0, 1), true, "відчинені: стулка збоку блокує");
  assert.equal(isBlocked(map, 24, 0, 2), false, "двері діють лише на своєму поверсі");

  // 3. Відчинити/зачинити: відстань, поверх, стан спільний
  const m2 = makeMap(["d2"]), d2 = m2.doors[0]!; const w2 = new World(m2); let changes = 0; w2.onDoorsChanged = () => changes++;
  const near = player(w2, 45, 0), far = player(w2, 45 + DOOR_REACH + 40, 0), upstairs = player(w2, 45, 0, 2);
  assert.equal(w2.setDoor(far, "d2", true), false, "далеко — не відчиниш");
  assert.equal(w2.setDoor(upstairs, "d2", true), false, "з іншого поверху — не відчиниш");
  assert.equal(w2.setDoor(near, "nope", true), false, "невідомі двері ігноруються");
  assert.equal(w2.setDoor(near, "d2", true), true, "поряд — відчиняється");
  assert.equal(d2.isOpen, true); assert.equal(changes, 1);
  assert.equal(w2.setDoor(near, "d2", true), false, "вже відчинені — нічого не змінюється, розсилки нема");
  assert.equal(changes, 1);
  assert.deepEqual(w2.doorsMessage(), { t: "doors", open: ["d2"] }, "клієнтам іде список відчинених");

  // 4. Зачинити не можна, поки в ЗОНІ хтось стоїть (навіть не під стулкою); коли пішов — зачиняється
  const inZone = player(w2, 10, 20);
  assert.equal(footInShapes(d2.open, 10, 20), false, "він не під стулкою");
  assert.equal(footInShapes(d2.zone, 10, 20), true, "але в зоні");
  assert.equal(w2.setDoor(near, "d2", false), false, "у зоні гравець — двері лишаються відчиненими");
  assert.equal(d2.isOpen, true); assert.equal(changes, 1, "розсилки нема");
  inZone.x = 90;
  assert.equal(w2.setDoor(near, "d2", false), true, "зона вільна — зачиняються");
  assert.equal(d2.isOpen, false);
  player(w2, 10, 20, 2); // на іншому поверсі в тих самих координатах — не заважає
  assert.equal(w2.setDoor(near, "d2", true), true); assert.equal(w2.setDoor(near, "d2", false), true);
  assert.equal(w2.setDoor(near, "d2", true), true);
  const inPassage = player(w2, 0, 0);
  assert.equal(w2.setDoor(near, "d2", false), false, "у проході гравець — не зачиняється");
  inPassage.x = 90;

  // 5. Відчиняючись, двері виштовхують усіх з зони «назад» (від центру дверей) у вільну точку; сторонніх не чіпають
  const w5 = new World(makeMap(["d5"])), d5 = w5.map.doors[0]!;
  const opener = player(w5, 45, 0), standing = player(w5, 24, 0), onlyZone = player(w5, 10, 20), bystander = player(w5, 100, 0);
  assert.equal(w5.setDoor(opener, "d5", true), true);
  for (const [pl, name] of [[standing, "під стулкою"], [onlyZone, "лише в зоні"]] as const) {
    assert.equal(isBlocked(w5.map, pl.x, pl.y, 1), false, name + ": гравця виставило з колізії");
    assert.equal(footInShapes(d5.zone, pl.x, pl.y), false, name + ": гравця виставило за межі зони");
    assert.ok(pl.x > 30, name + `: його виштовхнуло «назад» — від центру дверей (${pl.x.toFixed(1)},${pl.y.toFixed(1)})`);
  }
  assert.equal(bystander.x, 100); assert.equal(bystander.y, 0);
  assert.equal(opener.x, 45, "хто й так поза зоною — лишається на місці");

  // 6. Виштовхування не закидає в стіну: праворуч стіна -> гравця виставляє в інший бік, поза стіною і поза зоною
  const w6 = new World(makeMap(["d6"], [wallOf(1, 34, -200, 80, 200)])), d6 = w6.map.doors[0]!;
  const opener6 = player(w6, -30, 0), stuck = player(w6, 24, 0);
  assert.equal(w6.setDoor(opener6, "d6", true), true, "двері відчиняються");
  assert.equal(isBlocked(w6.map, stuck.x, stuck.y, 1), false, "гравця не закинуло в стіну чи колізію");
  assert.equal(footInShapes(d6.zone, stuck.x, stuck.y), false);
  assert.ok(stuck.x < 0, `стіна праворуч — його відсунуло ліворуч (${stuck.x.toFixed(1)})`);

  // 7. Нікуди відійти — двері не відчиняються; коли місце з'явилося — відчиняються
  const w7 = new World(makeMap(["d7"], [], { minX: -40, minY: -40, maxX: 40, maxY: 40 })), d7 = w7.map.doors[0]!;
  d7.zone = [{ shape: "poly", pts: rectPts(-200, -200, 200, 200) }];
  const opener7 = player(w7, 12, 0), neighbour = player(w7, -8, 10);
  const before = [neighbour.x, neighbour.y];
  assert.equal(w7.setDoor(opener7, "d7", true), false, "нікуди відштовхнути — не відчиняються");
  assert.equal(d7.isOpen, false); assert.deepEqual([neighbour.x, neighbour.y], before, "нікого не зрушено");
  d7.zone = [{ shape: "poly", pts: rectPts(-12, -34, 32, 34) }];
  assert.equal(w7.setDoor(opener7, "d7", true), true);
  assert.equal(d7.isOpen, true);

  // 8. Стан між перезапусками: файл, зіпсований файл, двері, яких уже нема
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doors-")); const file = path.join(dir, "sub", "doors.json");
  const mapA = makeMap(["a", "b", "c"]); mapA.doorsById.get("b")!.isOpen = true;
  saveDoorState(mapA, file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { open: ["b"] });
  const mapB = makeMap(["a", "b", "x"]);
  assert.equal(loadDoorState(mapB, file), 1); assert.equal(mapB.doorsById.get("b")!.isOpen, true); assert.equal(mapB.doorsById.get("a")!.isOpen, false);
  fs.writeFileSync(file, "{ це не json");
  assert.equal(loadDoorState(makeMap(["a"]), file), 0, "зіпсований файл не валить сервер");
  assert.equal(loadDoorState(makeMap(["a"]), path.join(dir, "нема.json")), 0, "нема файлу — усі двері зачинені");
  fs.rmSync(dir, { recursive: true, force: true });

  console.log("doors: OK");
}
