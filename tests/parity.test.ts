// Паритет з редактором: карта, зібрана scripts/build-map.mjs і намальована MapRenderer, має збігатися з GameCore редактора
// (shared/game-core.js — дослівна копія): порядок малювання (без персонажа і з ним у різних місцях, на різних рівнях),
// ховання верхніх поверхів/даху, рамки кожного тайла (pivot, ancDx/ancDy, точка на ромбі, кадри різної ширини, віддзеркалення).
// Карта — tests/fixtures/editor-map.json з редактора + доданi тайли з якорем, кадрами і віддзеркаленням.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../shared/sort.js";
import "../shared/game-core.js";
import { MapRenderer, type MapFile } from "../client/render/MapRenderer.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G = (globalThis as any).GameCore;

/** Підставний canvas: записує кожен drawImage як рядок «тайл|кадр sx,sw|позиція» (для віддзеркалення — pivot і зсув). */
function fakeCtx(log: string[]) {
  let tx = 0, ty = 0, kx = 1, ky = 1, saved = false;
  const ctx = {
    globalAlpha: 1,
    save() { saved = true; }, restore() { saved = false; tx = 0; ty = 0; kx = 1; ky = 1; },
    translate(x: number, y: number) { tx = x; ty = y; },
    scale(x: number, y: number) { kx = x; ky = y; },
    drawImage(img: { id: string }, sx: number, _sy: number, sw: number, _sh: number, dx: number, dy: number) {
      log.push(saved ? `${img.id}|${sx},${sw}|pivot ${tx},${ty} flip ${kx < 0 ? 1 : 0}${ky < 0 ? 1 : 0} at ${dx},${dy}` : `${img.id}|${sx},${sw}|${dx},${dy}`);
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function pngSize(dataURL: string) {
  const b = Buffer.from(dataURL.split(",")[1]!, "base64");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

/** Експорт редактора + тайли, яких нема в фікстурі: зсув маркера pivot, точка на ромбі, кадри різної ширини, віддзеркалення. */
function makeExport() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const raw: any = JSON.parse(fs.readFileSync("tests/fixtures/editor-map.json", "utf8"));
  const wall = raw.tiles.wall, tree = raw.tiles.tree;
  raw.tiles.treeOff = { ...tree, name: "treeOff", ancDx: 3, ancDy: -5 };
  raw.tiles.wallEdge = { ...wall, name: "wallEdge", edgeAnchorT: 0.375, pivotX: 0.3, pivotY: 0.9 };
  const { w } = pngSize(tree.dataURL);
  const a = Math.round(w * 0.4);
  raw.tiles.door = { ...tree, name: "door", animFrames: 2, frames: [{ x: 0, w: a, pivotX: 0.5, pivotY: 1 }, { x: a, w: w - a, pivotX: 0.2, pivotY: 0.95 }] };
  const P = (id: string, tileId: string, x: number, y: number, o = {}) => ({ id, tileId, x, y, z: 1, scaleX: 1, scaleY: 1, flipX: false, layerId: "O", level: 0, ...o });
  raw.placements.push(
    P("q1", "treeOff", 40, 30), P("q2", "wallEdge", -30, 50), P("q3", "door", 70, 70),
    P("q4", "tree", -70, 20, { flipX: true }), P("q5", "door", 10, 110, { flipX: true }), P("q6", "wallEdge", 90, 10, { flipY: true }),
  );
  return raw;
}

export function run(): void {
  const raw = makeExport();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parity-"));
  fs.cpSync("map-src", path.join(dir, "map-src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "export.json"), JSON.stringify(raw));
  const r = spawnSync(process.execPath, [path.resolve("scripts/build-map.mjs"), "export.json"], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, "збірка карти: " + r.stderr + r.stdout);
  const map = JSON.parse(fs.readFileSync(path.join(dir, "public/assets/map.json"), "utf8")) as MapFile;
  assert.equal(map.format, 9);

  // Еталон редактора
  const sizes: Record<string, { w: number; h: number }> = {};
  for (const [id, t] of Object.entries(raw.tiles) as [string, { dataURL: string }][]) sizes[id] = pngSize(t.dataURL);
  const W = G.makeWorld(raw, sizes);
  const keyP = (p: { tileId: string; x: number; y: number }) => { const a = G.anchor(W, raw.tiles[p.tileId]); return `${p.tileId}@${p.x + a.x},${p.y + a.y}`; };

  // Еталонний запис одного кадру редактора: GameCore.drawOrder + drawParams (кадр 1).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refLine = (p: any) => {
    if (p === G.ACTOR) return "ACTOR";
    const d = G.drawParams(W, p, 0);
    return d.transformed
      ? `${p.tileId}|${d.sx},${d.sw}|pivot ${d.pcx},${d.pcy} flip ${d.flipX ? 1 : 0}${d.flipY ? 1 : 0} at ${-d.bw * d.pvx},${-d.bh * d.pvy}`
      : `${p.tileId}|${d.sx},${d.sw}|${d.bx},${d.by}`;
  };

  // Гра
  const imgs = new Map(Object.keys(map.tiles).map((id) => [id, { id } as unknown as HTMLImageElement]));
  const R = new MapRenderer();
  R.build(map, imgs);
  const view = { left: -1e6, top: -1e6, right: 1e6, bottom: 1e6 };
  let now = 1000;
  function gameFrame(actor: { x: number; y: number; level: number } | null): string[] {
    const log: string[] = [];
    const v = actor ?? { x: 1e5, y: 1e5, level: -999 };
    const actors = actor ? [{ ...actor, draw: () => log.push("ACTOR") }] : [];
    // Тричі по 0.3 с — прозорість будинку встигає дійти до цілі (FADE_PER_SEC = 5); перевіряємо останній кадр.
    for (let k = 0; k < 3; k++) { now += 300; log.length = 0; R.draw(fakeCtx(log), view, now, v, actors); }
    return log;
  }

  // 1. Без персонажа: порядок і рамки кожного тайла
  const ref0 = G.drawOrder(W, raw.placements, null).map(refLine);
  assert.deepEqual(gameFrame(null), ref0, "кадр без персонажа (порядок і рамки)");

  // 2. Персонаж у різних місцях і на різних рівнях (разом з будинком: ховання поверхів і даху)
  W.placements = raw.placements;
  let checked = 0;
  for (const level of [-1, 0, 1, 3]) {
    for (let x = -160; x <= 160; x += 16) {
      for (let y = -120; y <= 200; y += 8) {
        const actor = { x, y, level };
        assert.deepEqual(gameFrame(actor), G.drawOrder(W, raw.placements, actor).map(refLine), `кадр з персонажем ${x},${y} рівень ${level}`);
        checked++;
      }
    }
  }
  console.log(`parity: OK (${ref0.length} тайлів, ${checked} положень персонажа)`);
}
