// ============================================================================
// client/render/Camera.ts
// Розкладка кадру: екран малюється у два етапи.
//  1) світ малюється у МАЛУ картинку: k "внутрішніх" пікселів на світовий піксель (k = 1/2/3),
//  2) ця картинка одним drawImage збільшується на екран у ЦІЛЕ число разів (unit = scale / k) — без розмиття.
// Це в рази менше пікселів для заповнення, ніж малювати кожен тайл одразу на повну роздільність телефона.
// Камера й персонаж округлюються до 1/k світового пікселя (а не до цілого): рух у k разів плавніший, і персонаж
// стоїть рівно в центрі екрана (камера й він беруть ОДНЕ округлене значення).
// ============================================================================
import type { View } from "./MapRenderer.js";

export interface Layout {
  /** Фізичних пікселів екрана на один світовий піксель (ціле). */
  scale: number;
  /** Внутрішніх пікселів малої картинки на один світовий піксель. */
  k: number;
  /** Скільки разів мала картинка збільшується на екран (scale / k, ціле). */
  unit: number;
  /** Розмір малої картинки (внутрішні пікселі). */
  lowW: number;
  lowH: number;
}

/** Масштаб, який ділиться на 2 або 3 (інакше k=1 і рух знову "східцями"): 5 -> 4, 7 -> 6. Менші 2 лишаємо як є. */
export function evenScale(s: number): number {
  const n = Math.max(1, Math.round(s));
  return n === 1 || n % 2 === 0 || n % 3 === 0 ? n : n - 1;
}

/** Найбільше k <= kMax, на яке ділиться scale (мінімум 1). */
export function pickK(scale: number, kMax: number): number {
  for (let k = Math.min(kMax, scale); k >= 2; k--) if (scale % k === 0) return k;
  return 1;
}

export function computeLayout(canvasW: number, canvasH: number, scale: number, kMax: number): Layout {
  const k = pickK(scale, kMax);
  const unit = scale / k;
  return { scale, k, unit, lowW: Math.ceil(canvasW / unit), lowH: Math.ceil(canvasH / unit) };
}

/** Округлення до 1/k світового пікселя. */
export const snapK = (v: number, k: number): number => Math.round(v * k) / k;

/** Лівий верхній кут малої картинки у внутрішніх пікселях: ноги гравця в центрі (камера трохи вище, щоб було видно голову). */
export function cameraFor(meX: number, meY: number, L: Layout): { camXk: number; camYk: number } {
  return { camXk: Math.round(meX * L.k) - Math.floor(L.lowW / 2), camYk: Math.round((meY - 32) * L.k) - Math.floor(L.lowH / 2) };
}

/** Видима область у світових координатах (з запасом pad для відсікання тайлів). */
export function viewFor(cam: { camXk: number; camYk: number }, L: Layout, pad = 8): View {
  return {
    left: cam.camXk / L.k - pad, top: cam.camYk / L.k - pad,
    right: (cam.camXk + L.lowW) / L.k + pad, bottom: (cam.camYk + L.lowH) / L.k + pad,
  };
}
