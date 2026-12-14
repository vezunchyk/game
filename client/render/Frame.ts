// ============================================================================
// client/render/Frame.ts
// Один кадр: світ -> мала картинка (k внутрішніх px на світовий px) -> одним drawImage на екран. Див. Camera.ts.
// Окремо від main.ts (там DOM і мережа), щоб перевіряти камеру й порядок дій тестом без браузера.
// ============================================================================
import { SPAWN_LEVEL } from "../../shared/constants.js";
import type { PlayerState } from "../../shared/protocol.js";
import { snapK, cameraFor, viewFor, type Layout } from "./Camera.js";
import type { MapRenderer, View } from "./MapRenderer.js";

export interface FrameDeps {
  /** Екран (повна роздільність). */
  ctx: CanvasRenderingContext2D;
  /** Мала картинка розміру layout.lowW × lowH і її контекст. */
  low: { width: number; height: number };
  lowCtx: CanvasRenderingContext2D;
  map: Pick<MapRenderer, "draw">;
  /** Малює одного персонажа (тінь, спрайт, нік) у малу картинку; координати гравця вже округлені до 1/k. */
  drawActor: (ctx: CanvasRenderingContext2D, p: PlayerState, now: number, isMe: boolean, k: number) => void;
  background: string;
}

/** Малює кадр; повертає мене (з координатами, округленими до 1/k) або null, якщо мене ще нема в знімку. */
export function renderFrame(
  d: FrameDeps, L: Layout, players: PlayerState[], myId: number, now: number,
  overlay?: (ctx: CanvasRenderingContext2D, view: View, me: PlayerState | null) => void,
): PlayerState | null {
  // КОПІЇ з округленням до 1/k: і камера, і гравці спираються на однакові значення, тож персонаж не "дрижить" відносно центру.
  const snapped = players.map((p) => ({ ...p, x: snapK(p.x, L.k), y: snapK(p.y, L.k) }));
  const me = snapped.find((p) => p.id === myId) ?? null;
  const cam = cameraFor(me?.x ?? 0, me?.y ?? 0, L);
  const view = viewFor(cam, L);

  const lc = d.lowCtx;
  lc.setTransform(1, 0, 0, 1, 0, 0);
  lc.fillStyle = d.background;
  lc.fillRect(0, 0, L.lowW, L.lowH);
  lc.setTransform(L.k, 0, 0, L.k, -cam.camXk, -cam.camYk);
  lc.imageSmoothingEnabled = false;

  d.map.draw(lc, view, now, { x: me?.x ?? 0, y: me?.y ?? 0, level: me?.level ?? SPAWN_LEVEL }, snapped.map((p) => ({
    x: p.x, y: p.y, level: p.level,
    draw: () => d.drawActor(lc, p, now, p.id === myId, L.k),
  })));
  overlay?.(lc, view, me);

  const ctx = d.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(d.low as CanvasImageSource, 0, 0, L.lowW, L.lowH, 0, 0, L.lowW * L.unit, L.lowH * L.unit);
  return me;
}
