// Камера й кадр: персонаж стоїть рівно в центрі малої картинки, рух кроками 1/k, мала картинка збільшується на екран у ціле число разів.
import assert from "node:assert/strict";
import type { PlayerState } from "../shared/protocol.js";
import { computeLayout, evenScale, pickK, snapK, cameraFor } from "../client/render/Camera.js";
import { renderFrame } from "../client/render/Frame.js";

type Call = [string, ...unknown[]];
function fakeCtx(log: Call[]) {
  return new Proxy({} as Record<string, unknown>, {
    get: (_t, k: string) => (k in _t ? _t[k] : (...a: unknown[]) => { log.push([k, ...a]); }),
    set: (t, k: string, v) => { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
}
const P = (id: number, x: number, y: number, level = 1): PlayerState => ({ id, nick: "n" + id, x, y, level, dir: 0, mv: false });

export function run(): void {
  // Масштаб і k
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(evenScale), [1, 2, 3, 4, 4, 6, 6, 8, 9]);
  assert.deepEqual([[6, 3], [4, 3], [5, 3], [2, 3], [3, 3], [1, 3], [12, 3], [8, 3]].map(([s, k]) => pickK(s!, k!)), [3, 2, 1, 2, 3, 1, 3, 2]);
  const L = computeLayout(1080, 2400, 6, 3);
  assert.deepEqual(L, { scale: 6, k: 3, unit: 2, lowW: 540, lowH: 1200 });
  assert.equal(L.lowW * L.lowH * 4, 1080 * 2400, "мала картинка рівно в 4 рази менша за екран (unit 2)");

  // Округлення до 1/k
  assert.equal(snapK(100.37, 3), 100.33333333333333);
  assert.equal(snapK(5, 1), 5);

  // Кадр: персонаж по центру при будь-яких дробових координатах; камера рухається кроком в 1 внутрішній піксель
  const logLow: Call[] = [], logScreen: Call[] = [];
  const seen: { tf: number[] | null; view: unknown; viewer: unknown; drew: number[][] }[] = [];
  let lastTransform: number[] | null = null;
  const lowCtx = new Proxy(fakeCtx(logLow) as unknown as Record<string, unknown>, {
    get: (t, k: string) => (k === "setTransform" ? (...a: number[]) => { lastTransform = a; logLow.push(["setTransform", ...a]); } : (t as Record<string, unknown>)[k]),
  }) as unknown as CanvasRenderingContext2D;
  const map = {
    draw: (_c: unknown, view: unknown, _now: number, viewer: unknown, actors: { x: number; y: number; draw: () => void }[]) => {
      const rec = { tf: lastTransform, view, viewer, drew: [] as number[][] };
      for (const a of actors) { rec.drew.push([a.x, a.y]); a.draw(); }
      seen.push(rec);
    },
  };
  const deps = { ctx: fakeCtx(logScreen), low: { width: L.lowW, height: L.lowH }, lowCtx, map, drawActor: () => {}, background: "#000" };

  const camXs: number[] = [];
  for (let i = 0; i < 12; i++) {
    const x = 100 + i * 0.1234, y = -50 + i * 0.0777;
    const me = renderFrame(deps, L, [P(1, x, y), P(2, 130.37, -49.9)], 1, 1000 + i, undefined);
    assert.ok(me);
    assert.equal(me.x * 3, Math.round(me.x * 3), "я стою на сітці 1/k");
    const rec = seen.at(-1)!;
    const [k, , , k2, tx, ty] = rec.tf!;
    assert.equal(k, 3); assert.equal(k2, 3);
    // ноги у внутрішніх пікселях = центр картинки, незалежно від дробової частини x, y
    assert.equal(me.x * 3 + tx!, Math.floor(L.lowW / 2));
    assert.equal(me.y * 3 - 32 * 3 + ty!, Math.floor(L.lowH / 2));
    assert.deepEqual(rec.drew[1]!.map((v) => v * 3), rec.drew[1]!.map((v) => Math.round(v * 3)), "інші гравці теж на сітці 1/k");
    camXs.push(-tx!);
  }
  // Камера зсувається кроками по 1 внутрішньому пікселю (а не по 3), тож рух у 3 рази плавніший за цілі світові пікселі
  const steps = camXs.slice(1).map((v, i) => v - camXs[i]!);
  assert.ok(steps.every((s) => s === 0 || s === 1), `кроки камери ${steps}`);
  assert.ok(steps.some((s) => s === 1) && steps.some((s) => s === 0));

  // Видима область покриває екран із запасом; глядач — це я
  const rec = seen.at(-1)!;
  const v = rec.view as { left: number; right: number; top: number; bottom: number };
  assert.ok(v.right - v.left >= L.lowW / L.k && v.bottom - v.top >= L.lowH / L.k);
  assert.equal((rec.viewer as { level: number }).level, 1);

  // Збільшення на екран: одним drawImage, ціле число разів (unit)
  const blit = logScreen.filter((c) => c[0] === "drawImage");
  assert.equal(blit.length, 12, "рівно один drawImage на екран за кадр (12 кадрів вище)");
  assert.deepEqual(blit.at(-1)!.slice(2), [0, 0, 540, 1200, 0, 0, 1080, 2400]);

  // Мене ще нема в знімку — камера в нулі, не падає
  assert.equal(renderFrame(deps, L, [], 1, 5, undefined), null);
  assert.deepEqual(cameraFor(0, 0, L), { camXk: -270, camYk: -96 - 600 });
  console.log("frame: OK");
}
