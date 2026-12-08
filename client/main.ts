// ============================================================================
// client/main.ts
// Точка входу клієнта: екран входу -> підключення -> ігровий цикл малювання.
// Клієнт НІЧОГО не вирішує: шле наміри, малює те, що прислав сервер.
// ============================================================================
import { DOOR_REACH } from "../shared/constants.js";
import type { ErrorCode, ServerMsg } from "../shared/protocol.js";
import { InputController } from "./input/InputController.js";
import { Joystick } from "./input/Joystick.js";
import { Keyboard } from "./input/Keyboard.js";
import { Connection } from "./net/Connection.js";
import { CharacterRenderer } from "./render/CharacterRenderer.js";
import { Interpolation } from "./render/Interpolation.js";
import { MapRenderer, type View } from "./render/MapRenderer.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ERROR_TEXT: Record<ErrorCode, string> = {
  bad_version: "Стара версія гри. Оновіть сторінку.",
  bad_nick: "Нік: 3–16 символів, літери, цифри, _ або -.",
  nick_taken: "Цей нік уже зайнятий іншим гравцем.",
  already_online: "Цей нік зараз у грі.",
  bad_message: "Помилка повідомлення.",
  rate_limit: "Забагато запитів.",
  server_error: "Помилка сервера. Спробуйте ще раз.",
};

const canvas = $<HTMLCanvasElement>("game");
const ctx = canvas.getContext("2d")!;
const debug = new URLSearchParams(location.search).has("debug");

declare const __BUILD_ID__: string;
// Мала мітка збірки в куті екрана (видно і в грі, і на скріншоті) — щоб одразу бачити, яка версія клієнта працює.
{
  const tag = document.createElement("div");
  tag.textContent = __BUILD_ID__ + " · map v9 · core · двері";
  tag.style.cssText = "position:fixed;left:6px;bottom:4px;z-index:50;font:10px monospace;color:#fff;opacity:.55;pointer-events:none";
  document.body.appendChild(tag);
  $("login-status").textContent = "збірка: " + __BUILD_ID__;
}
const conn = new Connection();
const interp = new Interpolation();
const map = new MapRenderer();
const chars = new CharacterRenderer();
const joystick = new Joystick($("joy-zone"));
const keyboard = new Keyboard();
const input = new InputController(conn, joystick, keyboard);

let myId = -1;
let nickForToken = "";
let debugCollisions: { floor: number; transition: boolean; pts: number[][] }[] = [];

// ---------- Двері: кнопка-значок у куті екрана, зʼявляється лише поряд з дверима ----------
const ICON_OPEN = '<svg viewBox="0 0 32 32" width="34" height="34"><path d="M7 4h12l6 3v21H7z" fill="none" stroke="#e8edd8" stroke-width="2" stroke-linejoin="round"/><path d="M12 8l7-2v20l-7 2z" fill="#e8edd8" opacity=".85"/><circle cx="17" cy="17" r="1.3" fill="#2a3020"/></svg>';
const ICON_CLOSED = '<svg viewBox="0 0 32 32" width="34" height="34"><rect x="8" y="4" width="16" height="24" rx="1" fill="none" stroke="#e8edd8" stroke-width="2"/><rect x="11" y="7" width="10" height="8" fill="#e8edd8" opacity=".5"/><rect x="11" y="17" width="10" height="8" fill="#e8edd8" opacity=".5"/><circle cx="21" cy="16" r="1.3" fill="#e8edd8"/></svg>';
let doorTarget: { id: string; open: boolean } | null = null;
function setDoorButton(t: { id: string; open: boolean } | null): void {
  const btn = $("door-btn");
  const changed = !t !== !doorTarget || (t && doorTarget && (t.id !== doorTarget.id || t.open !== doorTarget.open));
  doorTarget = t;
  if (!changed) return;
  btn.style.display = t ? "flex" : "none";
  // Значок показує, що станеться після натискання: двері зачинені -> «відчинити», відчинені -> «зачинити».
  if (t) btn.innerHTML = t.open ? ICON_CLOSED : ICON_OPEN;
}
$("door-btn").addEventListener("pointerdown", (e) => {
  e.preventDefault(); e.stopPropagation();
  if (doorTarget) conn.send({ t: "door", id: doorTarget.id, open: !doorTarget.open });
});

// ---------- Вхід -------------------------------------------------------------
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nick = $<HTMLInputElement>("nick").value.trim();
  const status = $("login-status");
  status.textContent = "Підключення...";
  nickForToken = nick;
  try {
    await Promise.all([map.load(), chars.load()]);
    if (debug) debugCollisions = await (await fetch("/assets/debug-collisions.json")).json();
    await conn.connect(nick, localStorage.getItem(`token:${nick.toLowerCase()}`) ?? undefined);
  } catch {
    status.textContent = "Не вдалося підключитися до сервера.";
  }
});

conn.onMessage = (msg: ServerMsg) => {
  if (msg.t === "welcome") {
    myId = msg.id;
    localStorage.setItem(`token:${nickForToken.toLowerCase()}`, msg.token);
    $("login").style.display = "none";
    $("joy-zone").style.display = "block";
    requestAnimationFrame(frame);
  } else if (msg.t === "error") {
    $("login-status").textContent = ERROR_TEXT[msg.code] ?? msg.code;
  } else if (msg.t === "snap") {
    interp.push(msg);
  } else if (msg.t === "doors") {
    map.setDoors(msg.open); // двері змінили кадр; кнопка оновиться в наступному кадрі
  }
};
conn.onClose = () => {
  setDoorButton(null);
  $("login").style.display = "flex";
  $("joy-zone").style.display = "none";
  if (!$("login-status").textContent?.includes("зайнятий")) $("login-status").textContent = "З'єднання втрачено. Увійдіть знову.";
};

// ---------- Малювання ----------------------------------------------------------
/** Масштаб картинки. Завжди ЦІЛЕ число, щоб піксель-арт був чітким. Міняти тут. */
const ZOOM_MIN = 2;
const ZOOM_MAX = 4;
const WORLD_PX_ACROSS = 200; // скільки світових пікселів має вміщатись по ширині екрана
function pickZoom(cssW: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(cssW / WORLD_PX_ACROSS)));
}

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
}
window.addEventListener("resize", resize);
resize();

function frame(): void {
  input.update();
  const now = performance.now();
  // Позиції — у цілі світові пікселі (КОПІЇ, щоб не псувати буфер інтерполяції): і камера, і гравець
  // спираються на одну цілу точку, тож персонаж не \"дрижить\" відносно центру екрана.
  const players = interp.sample().map((p) => ({ ...p, x: Math.round(p.x), y: Math.round(p.y) }));
  const me = players.find((p) => p.id === myId);

  const dpr = window.devicePixelRatio || 1;
  // Цілий масштаб (у фізичних пікселях): при дробовому (напр. 2.75 * 3) піксельна сітка \"пливе\".
  const scale = Math.max(1, Math.round(pickZoom(window.innerWidth) * dpr));
  const viewW = canvas.width / scale;
  const viewH = canvas.height / scale;
  // Камера стежить за персонажем там, де його видно: ноги в клітинці, підняті на поверх (ядро: actorDrawPos).
  const myFloor = me?.floor ?? 1;
  const myScreen = me ? map.drawPos(me.x, me.y, myFloor) : { x: 0, y: 0 };
  const camX = Math.round(myScreen.x) - Math.floor(viewW / 2);
  const camY = Math.round(myScreen.y) - 32 - Math.floor(viewH / 2);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#0b0d0a";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, -camX * scale, -camY * scale);
  ctx.imageSmoothingEnabled = false;

  const view: View = { left: camX - 8, top: camY - 8, right: camX + viewW + 8, bottom: camY + viewH + 8 };

  // Карта і персонажі: порядок малювання віддає ядро (core/scene.js) — персонаж у ньому звичайний елемент зі своїм поверхом.
  // Двері поряд (лише на поверсі гравця) -> кнопка в куті.
  setDoorButton(me ? map.nearestDoor(me.x, me.y, myFloor, DOOR_REACH) : null);
  map.draw(ctx, view, now, { x: me?.x ?? 0, y: me?.y ?? 0, floor: myFloor }, players.map((p) => ({
    x: p.x, y: p.y, floor: p.floor || 1,
    draw: (sx: number, sy: number) => chars.draw(ctx, { ...p, x: sx, y: sy }, now, p.id === myId),
  })));

  if (debug) { map.drawDebug(ctx, view); drawDebug(view, me ?? null); }
  requestAnimationFrame(frame);
}

/** ?debug у адресі: червоні контури колізій (сині — зони переходів між поверхами) поверх карти, піднятих на свій поверх. */
function drawDebug(_v: View, me: { x: number; y: number; floor?: number } | null): void {
  ctx.font = "5px monospace";
  if (me) {
    // Позиція ніг (клітинка) і поверх. Жовті крапки на карті — точки прив'язки тайлів (за ними сортується).
    const at = map.drawPos(me.x, me.y, me.floor ?? 1);
    ctx.fillStyle = "#0f0";
    ctx.fillText(`me ${Math.round(me.x)},${Math.round(me.y)} f${me.floor ?? 1}`, at.x - 40, at.y + 14);
  }
  ctx.lineWidth = 1;
  for (const c of debugCollisions) {
    const lift = map.liftOf(c.floor);
    ctx.strokeStyle = c.transition ? "rgba(60,140,255,0.95)" : "rgba(255,0,0,0.9)";
    ctx.beginPath();
    c.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x!, y! - lift) : ctx.lineTo(x!, y! - lift)));
    ctx.closePath();
    ctx.stroke();
  }
}
