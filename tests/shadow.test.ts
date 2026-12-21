// Шар тіней (client/render/ShadowLayer.ts): тіні підряд не темнішають, де накладаються. Послідовність дій на підробленому полотні.
import assert from "node:assert/strict";
import { ShadowLayer, type CanvasLike } from "../client/render/ShadowLayer.js";

interface Call { cv: string; op: string; comp?: string; args?: number[]; }

export function run(): void {
  const log: Call[] = [];
  let made = 0;
  const make = (w: number, h: number): CanvasLike => {
    const name = `cv${++made}`;
    let comp = "source-over";
    const ctx = {
      set globalCompositeOperation(v: string) { comp = v; }, get globalCompositeOperation() { return comp; },
      imageSmoothingEnabled: true,
      setTransform: (...a: unknown[]) => log.push({ cv: name, op: "setTransform", args: typeof a[0] === "object" ? [(a[0] as any).a, (a[0] as any).d, (a[0] as any).e, (a[0] as any).f] : (a as number[]) }),
      drawImage: (img: { id?: string }, ...a: number[]) => log.push({ cv: name, op: `drawImage:${img.id ?? "?"}`, comp, args: a }),
      clearRect: (...a: number[]) => log.push({ cv: name, op: "clearRect", args: a }),
      getImageData: () => ({ data: new Uint8ClampedArray([1, 2, 3, 0, 1, 2, 3, 10, 1, 2, 3, 255, 9, 9, 9, 0]) }),
      putImageData: (id: { data: Uint8ClampedArray }) => log.push({ cv: name, op: "putImageData", args: [id.data[3]!, id.data[7]!, id.data[11]!, id.data[15]!] }),
    };
    return { width: w, height: h, getContext: () => ctx };
  };
  const dstLog: Call[] = [];
  const dst = {
    canvas: { width: 100, height: 80 },
    getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: -10, f: -10 }),
    save: () => dstLog.push({ cv: "dst", op: "save" }),
    restore: () => dstLog.push({ cv: "dst", op: "restore" }),
    setTransform: (...a: number[]) => dstLog.push({ cv: "dst", op: "setTransform", args: a }),
    drawImage: (_i: unknown, ...a: number[]) => dstLog.push({ cv: "dst", op: "drawImage", args: a }),
  } as unknown as CanvasRenderingContext2D;
  const img = (id: string) => ({ id, naturalWidth: 4, naturalHeight: 1 });

  const layer = new ShadowLayer(make);
  // Темніша (0.6) додана ПЕРШОЮ, світліша (0.3) — другою: у шарі першою малюється світліша, темніша стирає її під собою й перемагає.
  layer.add({ img: img("dark"), sx: 0, sw: 8, sh: 8, x: 0, y: 0, op: 0.6 });
  layer.add({ img: img("light"), sx: 0, sw: 8, sh: 8, x: 4, y: 4, op: 0.3 });
  assert.equal(layer.size, 2);
  layer.flush(dst);
  assert.equal(layer.size, 0, "шар не очищений після малювання");

  const accDraws = log.filter((c) => c.cv === "cv1" && c.op.startsWith("drawImage")); // cv1 — шар (створюється першим), cv2, cv3 — маски
  assert.deepEqual(accDraws.map((c) => `${c.op}:${c.comp}`), [
    "drawImage:?:destination-out", "drawImage:light:source-over", // спершу світліша: її маска стирає, потім вона сама
    "drawImage:?:destination-out", "drawImage:dark:source-over",  // темніша стирає світлішу під собою й малюється зверху
  ]);
  // Маска: непрозорий піксель (alpha > 0) стає 255, прозорий лишається 0.
  const mk = log.find((c) => c.op === "putImageData");
  assert.deepEqual(mk?.args, [0, 255, 255, 0], "маска: alpha>0 -> 255");

  // На карту шар лягає одним малюванням у піксельних координатах (перетворення: масштаб 2, зсув -10): рамка (0,0)-(12*2-10,...)
  const d = dstLog.filter((c) => c.op === "drawImage");
  assert.equal(d.length, 1, "шар має лягти на карту одним малюванням");
  assert.deepEqual(d[0]!.args, [0, 0, 14, 14, 0, 0, 14, 14]);
  assert.deepEqual(dstLog.map((c) => c.op), ["save", "setTransform", "drawImage", "restore"]);
  // Після малювання ділянка шару стирається (інакше наступний кадр побачить старі тіні)
  assert.deepEqual(log.filter((c) => c.cv === "cv1" && c.op === "clearRect").map((c) => c.args), [[0, 0, 14, 14]]);

  // Рівна прозорість — порядок малювання зберігається; шар і маски повторно не створюються.
  log.length = 0; dstLog.length = 0;
  const madeBefore = made;
  layer.add({ img: img("a"), sx: 0, sw: 4, sh: 4, x: 0, y: 0, op: 0.5 });
  layer.add({ img: img("b"), sx: 0, sw: 4, sh: 4, x: 0, y: 0, op: 0.5 });
  layer.flush(dst);
  assert.deepEqual(log.filter((c) => c.cv === "cv1" && c.op.startsWith("drawImage:") && c.comp === "source-over").map((c) => c.op), ["drawImage:a", "drawImage:b"]);
  assert.equal(made - madeBefore, 2, "створено лише 2 нові маски (a, b), шар перевикористано");

  // Порожній шар нічого не малює.
  dstLog.length = 0; layer.flush(dst);
  assert.equal(dstLog.length, 0);
  console.log("shadow: OK");
}
