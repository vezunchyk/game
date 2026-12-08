// Тест малювання на ядрі (core/scene.js): порядок тайлів і персонажів, теги «Підлога»/«Балка», будинок за групою, підйом поверху, двері.
// Без браузера, на підставному canvas. Правила порядку тут не переписуються — перевіряємо, що клієнт малює саме те, що віддало ядро.
import assert from "node:assert/strict";
import { MapRenderer, type Actor, type MapFile, type Viewer } from "../client/render/MapRenderer.js";
import type { MapPlacement, MapTile } from "../shared/core.js";

type Img = HTMLImageElement;
const view = { left: -2000, top: -2000, right: 2000, bottom: 2000 };

interface Draw { id: string; alpha: number; sx: number; dx: number; dy: number; }
/** Підставний canvas: записує, які тайли й де намальовано. */
function fakeCtx(log: Draw[]) {
  const ctx: any = {
    globalAlpha: 1, save() {}, restore() {}, translate() {}, scale() {},
    drawImage(img: any, sx: number, _sy: number, _sw: number, _sh: number, dx: number, dy: number) { log.push({ id: img.id, alpha: ctx.globalAlpha, sx, dx, dy }); },
  };
  return ctx as CanvasRenderingContext2D;
}

/** Тайл, що стоїть ногами в точці розміщення (pivot — низ по центру). */
const tile = (o: Partial<MapTile> & { w?: number; h?: number } = {}): MapTile => ({ w: o.w ?? 40, h: o.h ?? 84, pivotX: 0.5, pivotY: 1, ...o });
const put = (id: string, tileId: string, x: number, y: number, o: Partial<MapPlacement> = {}): MapPlacement => ({ id, tileId, x, y, ...o });

function make(tiles: Record<string, MapTile>, placements: MapPlacement[], extra: Partial<MapFile> = {}, folders: MapFile["project"]["tileFolders"] = []): MapRenderer {
  const r = new MapRenderer();
  const imgs = new Map<string, Img>(Object.keys(tiles).map((id) => [id, { id } as unknown as Img]));
  r.build({ format: 9, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, project: { gridType: "isoPixel", cellSize: 64, floorH: 64, tiles, tileFolders: folders }, placements, ...extra }, imgs);
  return r;
}

let clock = 1000; // годинник тесту (мс): час тече лише вперед, як у грі
interface Spot { name: string; x: number; y: number; floor?: number; }
/** Кадр: персонажі разом з картою. Перед кадром даємо прозорості дійти до цілі. Повертає порядок (id тайлів і імена персонажів). */
function frame(r: MapRenderer, spots: Spot[], viewer?: Partial<Viewer>): { order: string[]; draws: Draw[]; at: Record<string, { x: number; y: number }> } {
  const me = spots[0]!;
  const v: Viewer = { x: viewer?.x ?? me.x, y: viewer?.y ?? me.y, floor: viewer?.floor ?? me.floor ?? 1 };
  const warm = fakeCtx([]);
  for (let i = 0; i < 20; i++) r.draw(warm, view, (clock += 200), v, []);
  const draws: Draw[] = [], order: string[] = [], at: Record<string, { x: number; y: number }> = {};
  const ctx = fakeCtx(draws);
  const actors: Actor[] = spots.map((a) => ({ x: a.x, y: a.y, floor: a.floor ?? 1, draw: (sx, sy) => { order.push(a.name); at[a.name] = { x: sx, y: sy }; } }));
  // порядок тайлів і персонажів разом: фіксуємо момент виклику персонажа серед малювання тайлів
  const origDraw = ctx.drawImage.bind(ctx);
  (ctx as any).drawImage = (...args: any[]) => { order.push(args[0].id + (ctx.globalAlpha < 1 ? "~" : "")); (origDraw as any)(...args); };
  r.draw(ctx, view, (clock += 200), v, actors);
  return { order, draws, at };
}
const P = (x: number, y: number, floor = 1): Spot[] => [{ name: "P", x, y, floor }];

export function run(): void {
  const tiles = {
    gr: tile({ w: 66, h: 33, pivotY: 0.5 }), wall: tile(), beam: tile({ h: 60 }), trim: tile({ h: 40 }), roof: tile({ w: 64, h: 40 }),
  };

  // 1. Персонаж — звичайний елемент за y ніг: перед стіною (y більший) — над нею, за стіною — під нею.
  const r1 = make(tiles, [put("w", "wall", 0, 0)]);
  assert.deepEqual(frame(r1, P(0, 20)).order, ["wall", "P"], "перед стіною — персонаж над нею");
  assert.deepEqual(frame(r1, P(0, -20)).order, ["P", "wall"], "за стіною — стіна над персонажем");

  // 2. Тег «Підлога» (на папці тайла): ромб завжди під усім, хоч би яка в нього y.
  const folders = [{ id: "fl", name: "Ромби", parentId: null, tag: "Підлога" }];
  const tilesF = { ...tiles, gr: tile({ w: 66, h: 33, pivotY: 0.5, folderId: "fl" }) };
  const r2 = make(tilesF, [put("g", "gr", 0, 50), put("w", "wall", 0, 0)], {}, folders);
  assert.deepEqual(frame(r2, P(0, -10)).order, ["gr", "P", "wall"], "ромб-підлога першим, далі за y");

  // 3. Тег «Балка» («над гравцем») — над персонажем, навіть коли за y була б позаду.
  const tilesB = { ...tiles, beam: tile({ h: 60, tag: "Балка" }) };
  const r3 = make(tilesB, [put("b", "beam", 0, -20)]);
  assert.deepEqual(frame(r3, P(0, 0)).order, ["P", "beam"], "балка з тегом — над гравцем");
  const r3b = make(tiles, [put("b", "beam", 0, -20)]);
  assert.deepEqual(frame(r3b, P(0, 0)).order, ["beam", "P"], "без тега — звичайний тайл за y");

  // 4. Будинок за групою: я на підлозі будинку — поверх 2 і дах гаснуть; нижній поверх і тайли без групи лишаються.
  const hp = (): MapPlacement[] => [
    put("grass", "wall", 300, 300),
    put("g1", "gr", 0, 0, { group: "б1", floor: 1 }),
    put("w1", "wall", 0, 0, { group: "б1", floor: 1 }),
    put("g2", "gr", 0, 0, { group: "б1", floor: 2 }),
    put("t2", "trim", 0, 5, { group: "б1", floor: 2 }),
    put("rf", "roof", 0, 9, { group: "б1", isRoof: true }),
  ];
  const r4 = make(tilesF, hp(), {}, folders);
  const out = frame(r4, P(500, 20)).order;
  assert.ok(out.includes("trim") && out.includes("roof") && out.includes("gr"), "поза будинком: поверх 2, дах і підлога на місці");
  assert.ok(out.indexOf("roof") > out.indexOf("trim") && out.indexOf("trim") > out.indexOf("gr"), "дах після поверху 2, поверх 2 після поверху 1");
  const inside = frame(r4, P(10, 10)).order;
  assert.ok(!inside.includes("trim") && !inside.includes("roof"), "на підлозі будинку: поверх 2 і дах зникли");
  assert.ok(inside.includes("gr") && inside.includes("P"), "мій поверх і я на місці");
  assert.equal(inside.filter((x) => x === "wall").length, 2, "трава (без групи) і стіна поверху 1 лишились");
  assert.ok(inside.indexOf("gr") < inside.indexOf("P"), "підлога під персонажем");
  const up = frame(r4, P(10, 10, 2), { floor: 2 }).order;
  assert.ok(up.includes("trim") && !up.includes("roof"), "на поверсі 2: поверх 2 на місці, дах зник");
  assert.ok(!up.some((x) => x.endsWith("~")), "після гасіння напівпрозорих тайлів не лишилось");

  // 5. Поверх піднімає і тайл, і персонажа на H*(поверх-1) = 64: клітинка лишається на землі.
  const lifted = frame(r4, P(500, 20, 2), { x: 500, y: 20, floor: 2 });
  assert.deepEqual(lifted.at["P"], { x: 500, y: 20 - 64 }, "ноги персонажа поверху 2 малюються на 64 вище клітинки");
  const trimAt = frame(r4, P(500, 20)).draws.find((d) => d.id === "trim")!;
  const trimFlat = make(tilesF, [put("t2", "trim", 0, 5)]);
  const flatAt = frame(trimFlat, P(500, 20)).draws.find((d) => d.id === "trim")!;
  assert.equal(trimAt.dy, flatAt.dy - 64, "тайл поверху 2 піднято на 64");
  assert.equal(r4.drawPos(7, 100, 3).y, 100 - 128, "поверх 3 — на 128");

  // 6. Двері: два кадри з різним pivot; стан задає сервер (setDoors), порядок не змінюється.
  const door: MapTile = { w: 40, h: 30, pivotX: 0.5, pivotY: 0.5, tag: "Двері", frames: [{ x: 0, w: 20, pivotX: 0.5, pivotY: 1 }, { x: 20, w: 20, pivotX: 0.25, pivotY: 0.9 }] };
  const r6 = make({ ...tiles, door }, [put("d1", "door", 100, 200)], { doors: [{ id: "d1", floor: 1, cx: 100, cy: 195 }] });
  const closed = frame(r6, P(0, 0)).draws.find((d) => d.id === "door")!;
  r6.setDoors(["d1"]);
  const open = frame(r6, P(0, 0)).draws.find((d) => d.id === "door")!;
  assert.equal(closed.sx, 0, "закриті — кадр 1"); assert.equal(open.sx, 20, "відчинені — кадр 2");
  assert.equal(closed.dx, 100 - 10, "кадр 1 стоїть за своїм pivot (0.5 від 20)"); assert.equal(open.dx, 100 - 5, "кадр 2 — за своїм pivot (0.25 від 20)");
  assert.deepEqual(r6.nearestDoor(100, 195, 1, 56), { id: "d1", open: true });
  assert.equal(r6.nearestDoor(100, 195, 2, 56), null, "двері іншого поверху не рахуються");
  assert.equal(r6.nearestDoor(300, 195, 1, 56), null, "далеко — немає");

  console.log("render: OK");
}
