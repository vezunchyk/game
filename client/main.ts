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
import { evenScale, computeLayout, type Layout } from "./render/Camera.js";
import { renderFrame } from "./render/Frame.js";
import { Interpolation } from "./render/Interpolation.js";
import { MapRenderer } from "./render/MapRenderer.js";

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
const ctx = canvas.getContext("2d", { alpha: false })!; // без прозорості: браузеру не треба змішувати сторінку з канвасом
// Мала картинка: світ малюється в неї (k внутрішніх px на світовий px), потім одним drawImage — на екран. Див. render/Camera.ts.
const low = document.createElement("canvas");
const lowCtx = low.getContext("2d", { alpha: false })!;
const debug = new URLSearchParams(location.search).has("debug");

declare const __BUILD_ID__: string;
// Мала мітка збірки в куті екрана (видно і в грі, і на скріншоті) — щоб одразу бачити, яка версія клієнта працює.
{
  const tag = document.createElement("div");
  tag.textContent = __BUILD_ID__ + " · map v8 · шар/z/y · двері";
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
/** Сервер вже показав причину відмови на екрані входу — не затирати її загальним «з'єднання втрачено». */
let loginError = false;

// ---------- Зв'язок пропав: гра не закривається, зверху — напис, поки Connection відновлює з'єднання ----------
const netBox = document.createElement("div");
netBox.style.cssText = "position:fixed;left:50%;top:max(10px,env(safe-area-inset-top));transform:translateX(-50%);z-index:60;padding:6px 14px;border-radius:8px;background:rgba(150,30,20,.9);color:#fff;font:600 14px system-ui,sans-serif;display:none;pointer-events:none;text-align:center;white-space:nowrap";
document.body.appendChild(netBox);
let netTimer: ReturnType<typeof setInterval> | null = null;
function showNetLost(): void {
  const upd = () => { netBox.textContent = `Зв'язок втрачено — відновлюємо… ${Math.floor(conn.lostForMs / 1000)} с`; };
  upd();
  netBox.style.display = "block";
  if (!netTimer) netTimer = setInterval(upd, 500);
}
function hideNetLost(): void {
  netBox.style.display = "none";
  if (netTimer) { clearInterval(netTimer); netTimer = null; }
}
conn.onState = (s) => (s === "lost" ? showNetLost() : hideNetLost());
let debugCollisions: number[][][] = [];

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

// ---------- Повний екран і горизонталь -----------------------------------------
/** Після входу просимо повний екран і горизонтальну орієнтацію. false — не чіпати орієнтацію (гра лишається вертикальною). */
const LOCK_LANDSCAPE = true;
const fsBtn = $("fs-btn");
/**
 * Повний екран (без адресного рядка) + блокування горизонталі. Браузер дозволяє це лише з жесту користувача,
 * тому викликається прямо з натискання «Увійти» і з кнопки ⛶. На iPhone (Safari) повного екрана для сторінок нема — там нічого не станеться.
 */
async function goFullscreen(): Promise<void> {
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
  try {
    if (!document.fullscreenElement) {
      if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: "hide" });
      else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
    }
    const so = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    if (LOCK_LANDSCAPE && so.lock) await so.lock("landscape"); // Chrome дозволяє лише у повному екрані
  } catch { /* браузер відмовив: граємо як є */ }
}
/** Кнопка ⛶ видна, коли ми в грі, повний екран підтримується, але зараз вимкнений (наприклад, вийшов жестом «назад»). */
function updateFsBtn(): void {
  const inGame = $("login").style.display === "none";
  fsBtn.style.display = inGame && document.fullscreenEnabled && !document.fullscreenElement ? "block" : "none";
}
document.addEventListener("fullscreenchange", updateFsBtn);
fsBtn.addEventListener("pointerdown", (e) => { e.stopPropagation(); void goFullscreen(); });

// ---------- Вхід -------------------------------------------------------------
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  void goFullscreen(); // одразу, поки жест ще «свіжий»; не чекаємо результату
  const nick = $<HTMLInputElement>("nick").value.trim();
  const status = $("login-status");
  loginError = false;
  status.textContent = "Підключення...";
  nickForToken = nick;
  try {
    await Promise.all([map.load(), chars.load()]);
    if (debug) debugCollisions = await (await fetch("/assets/debug-collisions.json")).json();
    await conn.connect(nick, localStorage.getItem(`token:${nick.toLowerCase()}`) ?? undefined);
  } catch {
    loginError = true; // не затирати цей напис загальним «з'єднання втрачено»
    status.textContent = "Не вдалося підключитися до сервера.";
  }
});

conn.onMessage = (msg: ServerMsg) => {
  if (msg.t === "welcome") {
    myId = msg.id;
    localStorage.setItem(`token:${nickForToken.toLowerCase()}`, msg.token);
    $("login").style.display = "none";
    $("joy-zone").style.display = "block";
    updateFsBtn();
    interp.clear(); // старі знімки попередньої сесії не потрібні
    startLoop();
  } else if (msg.t === "error") {
    loginError = true;
    $("login-status").textContent = ERROR_TEXT[msg.code] ?? msg.code;
  } else if (msg.t === "snap") {
    interp.push(msg);
  } else if (msg.t === "doors") {
    map.setDoors(msg.open); // двері змінили кадр; кнопка оновиться в наступному кадрі
  }
};
// Остаточне закриття (Connection уже не перепідключається): сервер відмовив назавжди або вхід не вдався.
conn.onClose = () => {
  stopLoop(); // інакше після повторного входу малювання запускалось би ще раз, і ще, і ще
  interp.clear();
  setDoorButton(null);
  hideNetLost();
  $("login").style.display = "flex";
  $("joy-zone").style.display = "none";
  updateFsBtn();
  if (!loginError) $("login-status").textContent = "З'єднання втрачено. Увійдіть знову.";
};

// ---------- Малювання ----------------------------------------------------------
/** Масштаб картинки. Завжди ЦІЛЕ число, щоб піксель-арт був чітким. Міняти тут. */
const ZOOM_MIN = 2;
const ZOOM_MAX = 4;
const WORLD_PX_ACROSS = 200; // скільки світових пікселів має вміщатись по ширині екрана
/**
 * Скільки внутрішніх пікселів мала картинка має на один світовий піксель (макс.; реально — найбільший дільник масштабу, див. pickK).
 * Більше — плавніший рух (крок 1/k світового пікселя), менше — менше пікселів для заповнення. 3 — золота середина; 1 = як раніше (по цілих пікселях).
 */
const SMOOTH_K = 3;
function pickZoom(cssW: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(cssW / WORLD_PX_ACROSS)));
}
/**
 * Горизонталь: масштаб рахуємо від ВИСОТИ екрана (від ширини вийшло б надто близько: по висоті влізло б усього ~3 зрости персонажа).
 * Скільки світових px має вміщатись по висоті. Менше — ближче, більше — далі.
 */
const WORLD_PX_TALL_LANDSCAPE = 280;
/** Ручний масштаб для пробування: відкрий гру з ?z=4 (3 = далеко, 4, 6 = як було, 8, 9 = близько). Фізичних px на піксель світу. */
const ZOOM_OVERRIDE = Number(new URLSearchParams(location.search).get("z")) || 0;
/** Масштаб кадру у фізичних px на світовий px (до evenScale). */
function pickScale(): number {
  const dpr = window.devicePixelRatio || 1;
  if (ZOOM_OVERRIDE > 0) return ZOOM_OVERRIDE;
  if (window.innerWidth > window.innerHeight) return Math.max(2, Math.round((window.innerHeight * dpr) / WORLD_PX_TALL_LANDSCAPE));
  return pickZoom(window.innerWidth) * dpr;
}

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(window.innerWidth * dpr);
  canvas.height = Math.floor(window.innerHeight * dpr);
}
window.addEventListener("resize", resize);
resize();

let layout: Layout | null = null;
/** Розкладка кадру для поточного екрана; мала картинка перестворюється лише коли змінився розмір чи масштаб. */
function currentLayout(): Layout {
  // Цілий масштаб у фізичних пікселях (при дробовому піксельна сітка "пливе"), підігнаний під дільник 2 або 3 для плавної камери.
  const L = computeLayout(canvas.width, canvas.height, evenScale(pickScale()), SMOOTH_K);
  if (!layout || layout.scale !== L.scale || layout.k !== L.k || layout.lowW !== L.lowW || layout.lowH !== L.lowH) {
    layout = L;
    low.width = L.lowW;
    low.height = L.lowH;
  }
  return layout;
}

// Один цикл малювання: стартує на welcome, зупиняється при розриві (інакше після повторного входу їх було б два, три...).
let running = false;
let rafId = 0;
function startLoop(): void {
  if (running) return;
  running = true;
  statLast = 0;
  rafId = requestAnimationFrame(frame);
}
function stopLoop(): void {
  running = false;
  cancelAnimationFrame(rafId);
}

// ?debug: згладжені FPS і час JS на кадр (щоб міряти на телефоні до/після змін)
let statLast = 0, statFps = 60, statMs = 0;
let lastErrorAt = 0;

function frame(): void {
  if (!running) return;
  // Наступний кадр замовляємо ДО малювання: збій у цьому кадрі (напр. побите зображення) не зупинить гру назавжди.
  rafId = requestAnimationFrame(frame);
  const t0 = performance.now();
  try {
    input.update();
    const players = interp.sample(t0);
    const me = renderFrame(
      { ctx, low, lowCtx, map, drawActor: (c, p, now, isMe, k) => chars.draw(c, p, now, isMe, k), background: "#0b0d0a" },
      currentLayout(), players, myId, t0,
      debug ? (c, v, m) => { map.drawDebug(c, v); drawDebug(c, m); } : undefined,
    );
    // Двері поряд (лише на рівні гравця) -> кнопка в куті.
    setDoorButton(me ? map.nearestDoor(me.x, me.y, me.level, DOOR_REACH) : null);
    if (debug) drawStats(t0);
  } catch (e) {
    if (t0 - lastErrorAt > 1000) { lastErrorAt = t0; console.error("[frame]", e); }
  }
}

function drawStats(t0: number): void {
  if (statLast) statFps += (1000 / Math.max(1, t0 - statLast) - statFps) * 0.05;
  statLast = t0;
  statMs += (performance.now() - t0 - statMs) * 0.05;
  const L = layout!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(0, 0, 330, 50);
  ctx.fillStyle = "#fff";
  ctx.font = "14px monospace";
  ctx.fillText(`${statFps.toFixed(0)} fps · кадр ${statMs.toFixed(2)} мс`, 8, 20);
  ctx.fillText(`scale ${L.scale} · k ${L.k} · мала ${L.lowW}×${L.lowH}`, 8, 40);
}

/** ?debug у адресі: червоні контури колізій поверх карти (перевірити, що все збігається). */
function drawDebug(c: CanvasRenderingContext2D, me: { x: number; y: number; level: number } | null): void {
  c.font = "5px monospace";
  if (me) {
    // Позиція ніг і поверх. Жовті крапки на карті — точки опори тайлів (за ними сортується).
    c.fillStyle = "#0f0";
    c.fillText(`me ${Math.round(me.x)},${Math.round(me.y)} L${me.level}`, me.x - 40, me.y + 14);
  }
  c.strokeStyle = "rgba(255,0,0,0.9)";
  c.lineWidth = 1;
  for (const poly of debugCollisions) {
    c.beginPath();
    poly.forEach(([x, y], i) => (i === 0 ? c.moveTo(x!, y!) : c.lineTo(x!, y!)));
    c.closePath();
    c.stroke();
  }
}
