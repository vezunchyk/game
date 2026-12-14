// ============================================================================
// server/network/Snapshots.ts
// Знімок світу для ОДНОГО клієнта. Замість «усі гравці з ніками щотіка всім» (трафік росте як N²):
//  - лише гравці поблизу мене (INTEREST_X/Y) і я сам;
//  - нік приходить один раз, коли гравець уперше з'являється для цього клієнта;
//  - нічого не змінилось — нічого не шлемо (але не рідше ніж раз на SNAP_KEEPALIVE_MS).
// Чиста логіка без мережі й WebSocket — щоб перевіряти тестами.
// ============================================================================
import { INTEREST_X, INTEREST_Y, SNAP_KEEPALIVE_MS } from "../../shared/constants.js";
import type { WirePlayer } from "../../shared/protocol.js";
import type { Player } from "../game/Player.js";

/** Знімок одного гравця, порахований ОДИН раз за тік і спільний для всіх клієнтів. */
export interface WireEntry { id: number; nick: string; w: WirePlayer; }

/** Що сервер памʼятає про кожного клієнта. */
export interface SnapState { known: Set<number>; lastSig: string; lastSentAt: number; }
export const newSnapState = (): SnapState => ({ known: new Set(), lastSig: "", lastSentAt: 0 });

const r1 = (v: number) => Math.round(v * 10) / 10;

export function wireEntries(players: Iterable<Player>): WireEntry[] {
  const out: WireEntry[] = [];
  for (const p of players) out.push({ id: p.id, nick: p.nick, w: [p.id, r1(p.x), r1(p.y), p.level, p.dir, p.moving ? 1 : 0] });
  return out;
}

/** JSON-рядок знімка для клієнта meId або null, якщо слати нічого (нічого не змінилось і keepalive ще не настав). */
export function snapshotFor(entries: WireEntry[], meId: number, st: SnapState, tick: number, now: number): string | null {
  const me = entries.find((e) => e.id === meId);
  const p: WirePlayer[] = [];
  const names: [number, string][] = [];
  for (const e of entries) {
    if (e.id !== meId && me && (Math.abs(e.w[1] - me.w[1]) > INTEREST_X || Math.abs(e.w[2] - me.w[2]) > INTEREST_Y)) continue;
    p.push(e.w);
    if (!st.known.has(e.id)) { st.known.add(e.id); names.push([e.id, e.nick]); }
  }
  const sig = JSON.stringify(p);
  if (names.length === 0 && sig === st.lastSig && now - st.lastSentAt < SNAP_KEEPALIVE_MS) return null;
  st.lastSig = sig;
  st.lastSentAt = now;
  return `{"t":"snap","tick":${tick},"p":${sig}${names.length ? `,"n":${JSON.stringify(names)}` : ""}}`;
}
