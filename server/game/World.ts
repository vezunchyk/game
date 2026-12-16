// ============================================================================
// server/game/World.ts
// Ігровий світ: карта + всі гравці онлайн. Єдине місце, що змінює стан гри.
// ============================================================================
import { DOOR_PUSH_MAX, DOOR_REACH, SPAWN_LEVEL } from "../../shared/constants.js";
import type { MsgDoors } from "../../shared/protocol.js";
import { config } from "../config.js";
import type { Door, GameMap } from "../map/MapLoader.js";
import { footInPolys, isBlocked } from "./Collision.js";
import { stepPlayer } from "./Movement.js";
import { Player } from "./Player.js";

export class World {
  readonly players = new Map<number, Player>();
  private nextId = 1;
  tick = 0;
  /** Викликається, коли змінився стан дверей (зберегти у файл і розіслати клієнтам). */
  onDoorsChanged: (() => void) | null = null;
  /** Викликається, коли гравець без зв'язку не повернувся за config.reconnectGraceMs і прибраний зі світу (зберегти позицію). */
  onPlayerExpired: ((player: Player) => void) | null = null;

  constructor(public readonly map: GameMap) {}

  /** Додає гравця у світ. Якщо збережена позиція не підходить — шукає вільне місце. */
  addPlayer(nick: string, savedX: number | null, savedY: number | null): Player {
    // Рівень у базі не зберігається: збережену точку перевіряємо на рівні спавну.
    let x: number, y: number, level = SPAWN_LEVEL;
    if (savedX !== null && savedY !== null && !isBlocked(this.map, savedX, savedY, SPAWN_LEVEL)) {
      x = savedX; y = savedY;
    } else {
      ({ x, y, level } = this.findSpawn());
    }
    const player = new Player(this.nextId++, nick, x, y);
    player.level = level; player.goodLevel = level;
    this.players.set(player.id, player);
    return player;
  }

  removePlayer(id: number): void {
    this.players.delete(id);
  }

  /** Гравець зі світу за ніком (без урахування регістру) — і той, що на зв'язку, і той, що в паузі після розриву. */
  playerByNick(nick: string): Player | undefined {
    const n = nick.toLowerCase();
    for (const p of this.players.values()) if (p.nick.toLowerCase() === n) return p;
    return undefined;
  }

  /** Спавн: з карти (якщо є вільна точка), інакше — спіраль навколо центру світу. */
  private findSpawn(): { x: number; y: number; level: number } {
    const free = this.map.spawns.filter((s) => !isBlocked(this.map, s.x, s.y, s.level));
    if (free.length > 0) return free[Math.floor(Math.random() * free.length)]!;

    const b = this.map.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    for (let r = 0; r < 600; r += 8) {
      for (let a = 0; a < 16; a++) {
        const x = cx + Math.cos((a / 16) * Math.PI * 2) * r;
        const y = cy + Math.sin((a / 16) * Math.PI * 2) * r * 0.5;
        if (!isBlocked(this.map, x, y, SPAWN_LEVEL)) return { x, y, level: SPAWN_LEVEL };
      }
    }
    return { x: cx, y: cy, level: SPAWN_LEVEL };
  }

  /** Список відчинених дверей для клієнтів. */
  doorsMessage(): MsgDoors {
    return { t: "doors", open: this.map.doors.filter((d) => d.isOpen).map((d) => d.id) };
  }

  /**
   * Гравець хоче відчинити (open = true) або зачинити (open = false) двері id. Повертає true, якщо стан змінився.
   * Правила: той самий рівень, гравець поряд (DOOR_REACH; по вертикалі вдвічі менше — ізометрія).
   * Зачинити не можна, поки в зоні дверей (або в колізії закритих дверей) стоїть хоч один гравець: двері лишаються відчиненими.
   * Відчиняючись, двері виштовхують усіх з зони (і з-під відчиненої стулки) у найближчу вільну точку.
   * Якщо комусь нікуди відійти, двері не відчиняються: нікого не закине в стіну чи в колізію.
   */
  setDoor(player: Player, id: string, open: boolean): boolean {
    const door = this.map.doorsById.get(id);
    if (!door || door.isOpen === open) return false;
    if (player.level !== door.level) return false;
    if (Math.hypot(player.x - door.cx, (player.y - door.cy) * 2) > DOOR_REACH) return false;
    const onLevel = [...this.players.values()].filter((p) => p.level === door.level);
    if (!open) {
      if (onLevel.some((p) => footInPolys(door.zone, p.x, p.y) || footInPolys(door.closed, p.x, p.y))) return false;
      door.isOpen = false;
    } else {
      // Спершу відчиняємо «умовно» і шукаємо місце для кожного, хто в зоні чи під стулкою. Не знайшлось комусь — скасовуємо.
      door.isOpen = true;
      const moves: { p: Player; x: number; y: number }[] = [];
      for (const p of onLevel) {
        if (!footInPolys(door.zone, p.x, p.y) && !footInPolys(door.open, p.x, p.y)) continue;
        const spot = this.findFreeSpot(door, p.x, p.y);
        if (!spot) { door.isOpen = false; return false; }
        moves.push({ p, ...spot });
      }
      for (const { p, x, y } of moves) { p.x = x; p.y = y; p.goodX = x; p.goodY = y; p.goodLevel = door.level; }
    }
    this.onDoorsChanged?.();
    return true;
  }

  /**
   * Найближча до (x, y) вільна точка поза зоною дверей (кільцями від гравця, до DOOR_PUSH_MAX px); у кільці перевага тій,
   * що лежить «назад» — від центру дверей. Вільна = не стіна, не колізія, не стулка і не зона. Нема такої — null.
   */
  private findFreeSpot(door: Door, x: number, y: number): { x: number; y: number } | null {
    let ax = x - door.cx, ay = (y - door.cy) * 2;
    const al = Math.hypot(ax, ay);
    if (al < 1e-6) { ax = 0; ay = 1; } else { ax /= al; ay /= al; }
    const STEPS = 32;
    for (let r = 2; r <= DOOR_PUSH_MAX; r += 2) {
      let best: { x: number; y: number } | null = null, bestDot = -Infinity;
      for (let i = 0; i < STEPS; i++) {
        const c = Math.cos((i / STEPS) * Math.PI * 2), s = Math.sin((i / STEPS) * Math.PI * 2);
        const nx = x + c * r, ny = y + s * r * 0.5; // ізометрія: по y вдвічі коротше
        if (isBlocked(this.map, nx, ny, door.level) || footInPolys(door.zone, nx, ny)) continue;
        const dot = c * ax + s * ay;
        if (dot > bestDot) { bestDot = dot; best = { x: nx, y: ny }; }
      }
      if (best) return best;
    }
    return null;
  }

  /** Один ігровий тік: рухаємо всіх гравців. Викликається з GameLoop. */
  update(now: number): void {
    this.tick++;
    for (const p of this.players.values()) {
      // Без зв'язку довше за паузу — прибираємо (delete під час обходу Map безпечний).
      if (p.disconnectedAt !== null && now - p.disconnectedAt >= config.reconnectGraceMs) {
        this.players.delete(p.id);
        this.onPlayerExpired?.(p);
        continue;
      }
      stepPlayer(p, this.map, now, config.inputTimeoutMs);
    }
  }
}
