// ============================================================================
// server/game/DoorStore.ts
// Стан дверей між перезапусками сервера: у файлі лежить лише список id ВІДЧИНЕНИХ дверей.
// Двері, яких уже нема в карті, ігноруються; нові двері зачинені.
// ============================================================================
import fs from "node:fs";
import path from "node:path";
import type { GameMap } from "../map/MapLoader.js";

/** Читає файл і відчиняє двері зі списку. Нема файлу чи він зіпсований — усі двері зачинені (гра не падає). */
export function loadDoorState(map: GameMap, file: string): number {
  let ids: string[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { open?: unknown };
    if (Array.isArray(raw.open)) ids = raw.open.filter((x): x is string => typeof x === "string");
  } catch {
    return 0;
  }
  let n = 0;
  for (const id of ids) {
    const d = map.doorsById.get(id);
    if (d) { d.isOpen = true; n++; }
  }
  return n;
}

/** Записує відчинені двері. Спершу у тимчасовий файл, потім перейменування: зіпсованого файла після збою не лишається. */
export function saveDoorState(map: GameMap, file: string): void {
  const open = map.doors.filter((d) => d.isOpen).map((d) => d.id);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ open }));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error("[doors] не вдалося зберегти стан дверей:", e);
  }
}
