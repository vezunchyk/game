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
  raw.tiles.door = { ...tree, name: "door", animFrames: 2, frames: [{ x: 0, w: a, pivotX: 0.5, pivotY: 1, anchorMode: "edge", edgeAnchorT: 0.375 }, { x: a, w: w - a, pivotX: 0.2, pivotY: 0.95, anchorMode: "center" }] };
  const P = (id: string, tileId: string, x: number, y: number, o = {}) => ({ id, tileId, x, y, z: 1, scaleX: 1, scaleY: 1, flipX: false, layerId: "O", level: 0, ...o });
  raw.placements.push(
    P("q1", "treeOff", 40, 30), P("q2", "wallEdge", -30, 50), P("q3", "door", 70, 70),
    P("q4", "tree", -70, 20, { flipX: true }), P("q5", "door", 10, 110, { flipX: true }), P("q6", "wallEdge", 90, 10, { flipY: true }),
  );
  // Справжні двері (тег «двері», 2 кадри з РІЗНОЮ прив'язкою до ромба) і стоячі тайли впритик до їхніх ліній сортування:
  // між лініями закритих і відчинених кадрів, а також точно на них (рівність розв'язується позицією шару і номером).
  raw.tiles.realDoor = { ...tree, name: "realDoor", tag: "Двері", animFrames: 2,
    frames: [{ x: 0, w: a, pivotX: 0.5, pivotY: 1, anchorMode: "edge", edgeAnchorT: 0.375 }, { x: a, w: w - a, pivotX: 0.2, pivotY: 0.95, anchorMode: "center" }] };
  const W0 = G.makeWorld(raw, {});
  const aTree = G.anchor(W0, tree), aD0 = G.anchor(W0, raw.tiles.realDoor, raw.tiles.realDoor.frames[0]), aD1 = G.anchor(W0, raw.tiles.realDoor, raw.tiles.realDoor.frames[1]);
  const DY = 300, ays = [DY + aD0.y, DY + aD1.y]; // лінії сортування закритих і відчинених
  const pts = (q: [number, number][]) => q.map(([x, y]) => ({ x, y }));
  raw.frameCollisions = [
    { shape: "poly", id: "fcA", placementId: "dq", tileId: "realDoor", frame: 0, pts: pts([[196, 290], [204, 290], [204, 300], [196, 300]]) },
    { shape: "poly", id: "fcB", placementId: "dq", tileId: "realDoor", frame: 1, pts: pts([[210, 290], [218, 290], [218, 300], [210, 300]]) },
  ];
  raw.placements.push(
    P("dq", "realDoor", 200, DY),
    P("dt1", "tree", 180, Math.min(...ays) + 1 - aTree.y), P("dt2", "tree", 220, Math.min(...ays) - aTree.y), P("dt3", "tree", 240, Math.max(...ays) - aTree.y),
    P("dt4", "tree", 160, Math.max(...ays) + 1 - aTree.y),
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
  assert.equal(map.format, 10);

  // Еталон редактора
  const sizes: Record<string, { w: number; h: number }> = {};
  for (const [id, t] of Object.entries(raw.tiles) as [string, { dataURL: string }][]) sizes[id] = pngSize(t.dataURL);
  const W = G.makeWorld(raw, sizes);
  const keyP = (p: { tileId: string; x: number; y: number }) => { const a = G.anchor(W, raw.tiles[p.tileId]); return `${p.tileId}@${p.x + a.x},${p.y + a.y}`; };

  // Еталонний запис одного кадру редактора: GameCore.drawOrder + drawParams (кадр 1).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refLine = (p: any) => {
    if (p === G.ACTOR) return "ACTOR";
    const d = G.drawParams(W, p); // кадр за animFrame (відчинені двері) або 0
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
  // 3. Прив'язка до ромба окремо для кожного кадру: зсув кадру в карті = рамка кадру в редакторі відносно якоря розміщення.
  for (const [id, tile] of Object.entries(raw.tiles) as [string, { frames?: unknown[] }][]) {
    if (!tile.frames || tile.frames.length < 2 || !map.tiles[id]) continue;
    const a0 = G.anchor(W, tile), p0 = { tileId: id, x: 0, y: 0, scaleX: 1, scaleY: 1 };
    tile.frames.forEach((_f, i) => {
      const b = G.box(W, p0, i), fr = map.tiles[id]!.fr[i]!;
      assert.deepEqual([fr[2], fr[3]], [b.x0 - a0.x, b.y0 - a0.y], `тайл ${id}: зсув кадру ${i + 1} (прив'язка кадру)`);
    });
  }
  assert.notDeepEqual(map.tiles.door!.fr.map((f) => f[2]), [-(map.tiles.door!.fr[0]![1] * 0.5), -(map.tiles.door!.fr[1]![1] * 0.2)], "кадри дверей мають різну прив'язку");

  // 4. «Я за будинком»: ті самі групи, що GameCore.fadeGroups (персонаж за групою -> дах і верхні поверхи прозоріють).
  let behindCount = 0;
  for (const level of [0, 1, 3]) {
    for (let x = -160; x <= 160; x += 16) {
      for (let y = -120; y <= 200; y += 8) {
        const actor = { x, y, level };
        const ref = Object.keys(G.fadeGroups(W, G.drawOrder(W, raw.placements, actor), actor)).sort();
        assert.deepEqual(R.behindGroups(actor, now).sort(), ref, `за будинком: персонаж ${x},${y} рівень ${level}`);
        if (ref.length) behindCount++;
      }
    }
  }
  assert.ok(behindCount > 0, "у тесті жодного разу не вийшло «за будинком» — перевірка порожня");
  // 5. Двері: лінія сортування — за прив'язкою ПОКАЗАНОГО кадру (відчинені = кадр 2), як у редакторі (animFrame = 1).
  const doorP = map.placements.find((p) => p[8] === 1)!;
  const doorAys = doorP[11] as number[];
  assert.notEqual(doorAys[0], doorAys[1], "у дверей різна лінія сортування кадрів");
  R.setDoors(["dq"]);
  const openList = raw.placements.map((p: { id: string }) => (p.id === "dq" ? { ...p, animFrame: 1 } : p));
  W.placements = openList;
  assert.deepEqual(gameFrame(null), G.drawOrder(W, openList, null).map(refLine), "відчинені двері: порядок як у редакторі");
  let doorChecked = 0;
  for (let x = 150; x <= 260; x += 22) {
    for (let y = doorAys[1] - 12; y <= doorAys[0] + 12; y += 3) {
      const actor = { x, y, level: 0 };
      assert.deepEqual(gameFrame(actor), G.drawOrder(W, openList, actor).map(refLine), `відчинені двері, персонаж ${x},${y}`);
      doorChecked++;
    }
  }
  R.setDoors([]);
  W.placements = raw.placements;
  assert.deepEqual(gameFrame(null), G.drawOrder(W, raw.placements, null).map(refLine), "двері зачинили — порядок як у закритих");
  console.log(`parity: OK (${ref0.length} тайлів, ${checked} положень персонажа, ${behindCount} разів «за будинком», ${doorChecked} положень біля дверей)`);
}
