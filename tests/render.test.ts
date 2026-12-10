// Тест MapRenderer (format 9) без браузера: персонаж у готовому порядку, рівні, ховання будинку, двері.
// Повний паритет з редактором — у tests/parity.test.ts; тут — дрібні правила, які легко зламати.
import assert from "node:assert/strict";
import { SortRules } from "../shared/rules.js";
import { MapRenderer, type BuildingInfo, type MapFile, type Placement } from "../client/render/MapRenderer.js";

const { FLOOR, STAND, OVER } = SortRules.CLS;
const view = { left: -1000, top: -1000, right: 1000, bottom: 1000 };

function fakeCtx(log: string[]) {
  const ctx = {
    globalAlpha: 1,
    save() {}, restore() {}, translate() {}, scale() {},
    drawImage(img: { id: string }, sx: number) { log.push(img.id + (sx ? ":" + sx : "") + (ctx.globalAlpha < 1 ? "~" : "")); },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}
const tile = { h: 84, fr: [[0, 40, -20, -84]] as [number, number, number, number][], n: 1, ms: 150, loop: 0 };
const door = { h: 84, fr: [[0, 40, -20, -84], [40, 30, -10, -84]] as [number, number, number, number][], n: 2, ms: 150, loop: 0 };
/** Розміщення вже в порядку малювання: [id, ax, ay, flags, level, cls, gf, building, door, af] */
const P = (id: string, ay: number, o: { level?: number; cls?: number; gf?: number; b?: number; door?: number; roof?: boolean } = {}): Placement =>
  [id, 0, ay, o.roof ? 4 : 0, o.level ?? 1, o.cls ?? STAND, o.gf ?? 1, o.b ?? 0, o.door ?? 0, -1];

function make(placements: Placement[], buildings: BuildingInfo[] = [], doors: MapFile["doors"] = []): MapRenderer {
  const tiles: MapFile["tiles"] = {};
  for (const p of placements) tiles[p[0]] = p[8] ? door : tile;
  const r = new MapRenderer();
  r.build({ format: 9, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, tiles, buildings, doors, placements },
    new Map(Object.keys(tiles).map((id) => [id, { id } as unknown as HTMLImageElement])));
  return r;
}
let clock = 1000;
function frame(r: MapRenderer, me: { x: number; y: number; level: number }): string[] {
  const log: string[] = [];
  for (let k = 0; k < 3; k++) { clock += 300; log.length = 0; r.draw(fakeCtx(log), view, clock, me, [{ ...me, draw: () => log.push("P") }]); }
  return log;
}

export function run(): void {
  // Персонаж — стоячий свого рівня: за y ніг; при рівному y — після тайла; підлога під ним, балка над ним.
  const r1 = make([P("g", 500, { cls: FLOOR }), P("a", 10), P("b", 50), P("c", 90), P("beam", 0, { cls: OVER })]);
  assert.deepEqual(frame(r1, { x: 0, y: 50, level: 1 }), ["g", "a", "b", "P", "c", "beam"]);
  assert.deepEqual(frame(r1, { x: 0, y: 200, level: 1 }), ["g", "a", "b", "c", "P", "beam"]);

  // Рівень головніший за y: персонаж рівня 1 над усім рівня 0 і під усім рівня 2.
  const r2 = make([P("low", 999, { level: 0 }), P("mid", 10), P("high", -999, { level: 2 })]);
  assert.deepEqual(frame(r2, { x: 0, y: 0, level: 1 }), ["low", "P", "mid", "high"]);
  assert.deepEqual(frame(r2, { x: 0, y: 0, level: -1 }), ["P", "low", "mid", "high"]);

  // Будинок: ноги в ромбі підлоги поверху 1 на моєму рівні — поверх 2 і дах гаснуть, поверх 1 лишається.
  const house: BuildingInfo[] = [{ name: "б1", floors: { "1": [[0, 0, 100, 50, 1]], "2": [[0, 0, 100, 50, 2]] } }];
  const r3 = make([P("f1", 0, { cls: FLOOR, b: 1 }), P("w1", 60, { b: 1 }), P("f2", 0, { level: 2, cls: FLOOR, gf: 2, b: 1 }), P("roof", 0, { level: 3, gf: 1000, b: 1, roof: true })], house);
  assert.deepEqual(frame(r3, { x: 0, y: 20, level: 1 }), ["f1", "P", "w1"], "у будинку на 1 поверсі");
  assert.deepEqual(frame(r3, { x: 0, y: 20, level: 2 }), ["f1", "w1", "f2", "P"], "на 2 поверсі: дах сховано");
  assert.deepEqual(frame(r3, { x: 500, y: 500, level: 1 }), ["f1", "w1", "P", "f2", "roof"], "поза будинком усе видно");
  assert.deepEqual(frame(r3, { x: 0, y: 20, level: 0 }), ["P", "f1", "w1", "f2", "roof"], "ромб іншого рівня не рахується");

  // Двері: кадр за станом із сервера; кнопка лише на рівні дверей.
  const r4 = make([P("d", 0, { door: 1 })], [], [{ id: "p9", level: 1, cx: 0, cy: 0 }]);
  assert.deepEqual(frame(r4, { x: 0, y: 10, level: 1 }), ["d", "P"]);
  r4.setDoors(["p9"]);
  assert.deepEqual(frame(r4, { x: 0, y: 10, level: 1 }), ["d:40", "P"], "відчинені — кадр 2");
  assert.equal(r4.nearestDoor(0, 0, 1, 20)?.open, true);
  assert.equal(r4.nearestDoor(0, 0, 2, 20), null, "двері іншого рівня недоступні");

  console.log("render: OK");
}
