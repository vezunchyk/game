// ============================================================================
// server/game/World.ts
// Ігровий світ: карта + всі гравці онлайн. Єдине місце, що змінює стан гри.
// ============================================================================
import { DOOR_COOLDOWN_MS, DOOR_NUDGE_MAX, DOOR_REACH, ISO_Y_SCALE } from "../../shared/constants.js";
import type { MsgDoors, MsgSnapshot, PlayerState } from "../../shared/protocol.js";
import { config } from "../config.js";
import type { Door, GameMap } from "../map/MapLoader.js";
import { isBlocked, polysBlockFoot, segmentFree } from "./Collision.js";
import { stepPlayer } from "./Movement.js";
import { Player } from "./Player.js";

export class World {
  readonly players = new Map<number, Player>();
  private nextId = 1;
  tick = 0;
  /** Викликається, коли змінився стан дверей (зберегти у файл і розіслати клієнтам). */
  onDoorsChanged: (() => void) | null = null;

  constructor(public readonly map: GameMap) {}

  /** Додає гравця у світ. Якщо збережена позиція не підходить — шукає вільне місце. */
  addPlayer(nick: string, savedX: number | null, savedY: number | null): Player {
    let x: number, y: number;
    if (savedX !== null && savedY !== null && !isBlocked(this.map, savedX, savedY, 1)) {
      x = savedX; y = savedY;
    } else {
      ({ x, y } = this.findSpawn());
    }
    const player = new Player(this.nextId++, nick, x, y);
    this.players.set(player.id, player);
    return player;
  }

  removePlayer(id: number): void {
    this.players.delete(id);
  }

  /** Спавн: з карти (якщо є вільна точка), інакше — спіраль навколо центру світу. */
  private findSpawn(): { x: number; y: number } {
    const free = this.map.spawns.filter((s) => !isBlocked(this.map, s.x, s.y, 1));
    if (free.length > 0) return free[Math.floor(Math.random() * free.length)]!;

    const b = this.map.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    for (let r = 0; r < 600; r += 8) {
      for (let a = 0; a < 16; a++) {
        const x = cx + Math.cos((a / 16) * Math.PI * 2) * r;
        const y = cy + Math.sin((a / 16) * Math.PI * 2) * r * 0.5;
        if (!isBlocked(this.map, x, y, 1)) return { x, y };
      }
    }
    return { x: cx, y: cy };
  }

  /** Список відчинених дверей для клієнтів. */
  doorsMessage(): MsgDoors {
    return { t: "doors", open: this.map.doors.filter((d) => d.isOpen).map((d) => d.id) };
  }

  /**
   * Гравець хоче відчинити (open = true) або зачинити (open = false) двері id. Повертає true, якщо стан змінився.
   * Правила: той самий поверх, гравець поряд (DOOR_REACH; по вертикалі вдвічі менше — ізометрія), після зміни стану
   * DOOR_COOLDOWN_MS не можна міняти знову. Зачиняються лише коли в проході нікого нема (інакше мовчки лишаються відчиненими).
   * Відчиняються завжди; усіх, хто стоїть там, де постане відчинена стулка, двері відсувають до найближчого вільного місця.
   */
  setDoor(player: Player, id: string, open: boolean, now: number = Date.now()): boolean {
    const door = this.map.doorsById.get(id);
    if (!door || door.isOpen === open) return false;
    if (player.floor !== door.floor || player.stair >= 0) return false;
    if (Math.hypot(player.x - door.cx, (player.y - door.cy) * 2) > DOOR_REACH) return false;
    if (now - door.lastToggleAt < DOOR_COOLDOWN_MS) return false;
    if (!open) {
      for (const p of this.players.values()) {
        if (p.floor === door.floor && p.stair < 0 && polysBlockFoot(door.closed, p.x, p.y)) return false;
      }
    }
    door.isOpen = open;
    door.lastToggleAt = now;
    if (open) this.nudgeOut(door);
    this.onDoorsChanged?.();
    return true;
  }

  /**
   * Відсуває всіх, хто опинився під відчиненою стулкою, до найближчої вільної точки (до DOOR_NUDGE_MAX px).
   * Шлях не має йти крізь стіни (стулку, з-під якої виходимо, не враховуємо): інакше гравця відкинуло б на той бік стіни.
   * Якщо чистого шляху нема — беремо найближчу вільну точку, щоб ніхто не лишився всередині стулки.
   */
  private nudgeOut(door: Door): void {
    const floor = door.floor;
    for (const p of this.players.values()) {
      if (p.floor !== floor || p.stair >= 0 || !polysBlockFoot(door.open, p.x, p.y)) continue;
      let best: { x: number; y: number } | null = null;
      let fallback: { x: number; y: number } | null = null;
      for (let r = 1; r <= DOOR_NUDGE_MAX && !best; r++) {
        for (let k = 0; k < 32; k++) {
          const a = (k / 32) * Math.PI * 2;
          const nx = p.x + Math.cos(a) * r, ny = p.y + Math.sin(a) * r * ISO_Y_SCALE; // ізометрія: по y удвічі коротше
          if (isBlocked(this.map, nx, ny, floor)) continue;
          if (segmentFree(this.map, p.x, p.y, nx, ny, floor, door)) { best = { x: nx, y: ny }; break; }
          fallback ??= { x: nx, y: ny };
        }
      }
      const to = best ?? fallback;
      if (!to) continue; // нікуди відсунути — далі спрацює unstuck у русі
      p.x = to.x; p.y = to.y;
      p.goodX = to.x; p.goodY = to.y; p.goodFloor = floor;
    }
  }

  /** Один ігровий тік: рухаємо всіх гравців. Викликається з GameLoop. */
  update(now: number): void {
    this.tick++;
    for (const p of this.players.values()) {
      stepPlayer(p, this.map, now, config.inputTimeoutMs);
    }
  }

  /** Знімок стану для розсилки клієнтам. */
  snapshot(): MsgSnapshot {
    const players: PlayerState[] = [];
    for (const p of this.players.values()) {
      players.push({
        id: p.id,
        nick: p.nick,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        floor: p.floor,
        dir: p.dir,
        mv: p.moving,
        st: p.stair >= 0 ? this.map.stairs[p.stair]!.high : 0,
      });
    }
    return { t: "snap", tick: this.tick, players };
  }
}
