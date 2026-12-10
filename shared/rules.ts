// ============================================================================
// shared/rules.ts — типізований доступ до shared/sort.js (дослівна копія js/sort.js з редактора TileWeaver).
// Сам sort.js НЕ міняти: оновлювати лише копіюванням з редактора.
// ============================================================================
import "./sort.js";

export interface SortItem { level: number; cls: number; y: number; li: number; n: number; }
export interface SortRulesApi {
  CLS: { FLOOR: number; SHADOW: number; STAND: number; OVER: number };
  classFromTag(v: unknown): number;
  layerLevel(l: unknown): number;
  compare(a: SortItem, b: SortItem): number;
  sortItems<T extends SortItem>(items: T[]): T[];
}

export const SortRules = (globalThis as unknown as { SortRules: SortRulesApi }).SortRules;
