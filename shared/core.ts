// ============================================================================
// shared/core.ts
// Типізований вхід у ядро TileWeaver (core/*.js, UMD без залежностей). Єдине місце, де гра підключає ядро:
// і сервер (рух, колізії, поверхи), і клієнт (порядок малювання, «я в будинку», геометрія тайлів) беруть правила звідси.
// Саме ядро (core/) змінюється лише разом з редактором — у грі його не правлять.
// ============================================================================
import type * as T from "../core/index.js";

// @ts-ignore  (UMD-файли без типів; типи — core/index.d.ts)
import sortJs from "../core/sort.js";
// @ts-ignore
import geometryJs from "../core/geometry.js";
// @ts-ignore
import sceneJs from "../core/scene.js";
// @ts-ignore
import movementJs from "../core/movement.js";

export const SortRules = sortJs as unknown as typeof T.SortRules;
export const TWGeometry = geometryJs as unknown as typeof T.TWGeometry;
export const TWScene = sceneJs as unknown as typeof T.TWScene;
export const TWMove = movementJs as unknown as typeof T.TWMove;

export type CoreGrid = T.Grid;
export type CoreCollision = T.CoreCollision;
export type CoreProject = T.CoreProject;
export type MoveState = T.MoveState;

/** Тайл ядра + поля, які потрібні лише грі (анімація). */
export interface MapTile extends T.CoreTile { animFrameMs?: number; animLoop?: boolean; }
/** Розміщення ядра + віддзеркалення (малює клієнт; ядро його не чіпає). */
export interface MapPlacement extends T.CorePlacement { flipX?: boolean; flipY?: boolean; }
