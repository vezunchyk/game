// Типи ядра TileWeaver (core/*.js). Підключення в TS: import "./core/sort.js" тощо або через require.
export type Grid = { gridType: 'iso' | 'isoPixel' | 'isoAsym' | 'top' | 'side'; cellSize: number };
export interface CoreTile {
  w: number; h: number;                       // розмір КАРТИНКИ (усієї смуги кадрів)
  pivotX?: number; pivotY?: number; anchor?: string;
  edgeAnchorT?: number; gridAnchor?: string; ancDx?: number; ancDy?: number;
  animFrames?: number; frames?: { x: number; w: number; pivotX: number; pivotY: number }[];
  tag?: string; folderId?: string | null;
}
export interface CorePlacement {
  id?: string; tileId: string; x: number; y: number; z?: number;
  scaleX?: number; scaleY?: number; group?: string; floor?: number; isRoof?: boolean; tag?: string; shadowOf?: string;
}
export interface CoreProject {
  gridType: Grid['gridType']; cellSize: number; floorH?: number;
  tiles: Record<string, CoreTile>; tileFolders?: { id: string; name?: string; parentId?: string | null; tag?: string }[];
  placements: CorePlacement[];
}
export interface Box { x0: number; y0: number; x1: number; y1: number; w: number; h: number; pv: { x: number; y: number }; ax: number; ay: number }
export interface CoreActor { x: number; y: number; floor: number; [k: string]: unknown }
export type DrawEntry = { kind: 'placement'; p: CorePlacement } | { kind: 'actor'; actor: CoreActor };

export const TWGeometry: {
  diamondVertices(g: Grid): { x: number; y: number }[];
  pointOnDiamond(g: Grid, t: number): { x: number; y: number };
  baseAnchor(g: Grid, tile: CoreTile): { x: number; y: number };
  anchor(g: Grid, tile: CoreTile): { x: number; y: number };
  tilePivot(tile: CoreTile): { x: number; y: number };
  hasVariableFrames(tile: CoreTile): boolean;
  lift(p: CorePlacement, floorH: number): number;
  bbox(g: Grid, tile: CoreTile, p: CorePlacement, floorH: number, frameIdx?: number): Box;
  sortLine(g: Grid, tile: CoreTile, p: CorePlacement): number;
};
export const TWScene: {
  makeContext(project: CoreProject): unknown;
  order(ctx: unknown, placements: CorePlacement[], actors?: CoreActor[], opts?: { viewer?: number }): { order: DrawEntry[]; inside: string[] };
  hiddenFor(p: CorePlacement, inside: Record<string, boolean>, viewerFloor: number): boolean;
  insideGroups(ctx: unknown, placements: CorePlacement[], x: number, y: number, floor: number): Record<string, boolean>;
  actorDrawPos(ctx: unknown, actor: CoreActor): { x: number; y: number };
  floorOf(p: CorePlacement): number;
  isGround(ctx: unknown, p: CorePlacement): boolean;
  drawClass(ctx: unknown, p: CorePlacement): number;
  sortLine(ctx: unknown, p: CorePlacement): number;
};
export const SortRules: {
  CLS: { FLOOR: 0; SHADOW: 1; STAND: 2; OVER: 3 };
  liftY(floor: number, H: number): number;
  classFromTag(v: unknown): number;
  sortItems<T>(items: T[]): T[];
  compare(a: unknown, b: unknown): number;
};

export interface MoveState { x: number; y: number; floor: number; zone: string | null }
export interface CoreCollision { id?: string; shape: 'rect' | 'circle' | 'poly'; type?: 'solid' | 'trigger' | 'floorTransition'; onFloor?: number; fromFloor?: number; toFloor?: number; [k: string]: unknown }
export interface MoveData { collisions: CoreCollision[]; placements: CorePlacement[]; frameCollisions?: (CoreCollision & { placementId: string; frame: number })[]; tiles?: Record<string, { frames?: unknown[] }> }
export const TWMove: {
  FOOT: number[][]; STEP: number;
  makeIndex(data: MoveData): unknown;
  colliders(index: unknown, floor: number, frameOf?: (placementId: string) => number): CoreCollision[];
  blockedAt(cols: CoreCollision[], x: number, y: number): boolean;
  moveRaw(cols: CoreCollision[], x: number, y: number, tx: number, ty: number): { x: number; y: number };
  updateFloor(index: unknown, st: MoveState): MoveState;
  step(index: unknown, st: MoveState, tx: number, ty: number, opts?: { collide?: boolean; frameOf?: (placementId: string) => number }): MoveState;
};
