// ============================================================================
// client/net/Connection.ts
// WebSocket-з'єднання із сервером. Знає тільки про повідомлення, не про малювання.
//
// Не викидає з гри при збої мережі (вайфай -> мобільний, пропав інтернет на секунду):
//  - після першого welcome розрив НЕ закінчує гру: сокет відкривається знову (паузи 0.3 -> 0.7 -> 1.5 -> 3 -> 5 с, далі кожні 5 с)
//    з тим самим ніком і токеном; сервер тримає гравця у світі (config.reconnectGraceMs) і віддає ту саму сесію;
//  - «тихий» обрив (мережа змінилась, а сокет «висить» відкритим) ловимо за мовчанням: сервер шле знімок щонайменше
//    раз на SNAP_KEEPALIVE_MS, тож якщо SILENCE_MS нічого нема — вважаємо зв'язок мертвим;
//  - подія браузера online / повернення на вкладку / зміна типу мережі — одразу перевіряємо живість і не чекаємо паузу.
// Закриваємо остаточно (onClose) лише коли сервер відмовив назавжди (стара версія, нік зайнятий...) або з'єднання
// не вдалося встановити взагалі (ще до першого welcome).
// ============================================================================
import { PROTOCOL_VERSION } from "../../shared/constants.js";
import type { ClientMsg, ErrorCode, ServerMsg } from "../../shared/protocol.js";

/** Скільки мс без жодного повідомлення від сервера вважаємо обривом. */
const SILENCE_MS = 4000;
/** Те саме, але коли браузер натякає на зміну мережі / вкладка знову видима: перевіряємо суворіше. */
const SILENCE_HINT_MS = 1800;
/** Скільки чекати на встановлення сокета, перш ніж спробувати знову. */
const CONNECT_TIMEOUT_MS = 6000;
/** Паузи між спробами підключення (остання повторюється). */
const BACKOFF_MS = [300, 700, 1500, 3000, 5000];
/** Відмови, після яких повторювати марно: потрібна дія людини (оновити сторінку, інший нік). */
const FATAL: ReadonlySet<ErrorCode> = new Set<ErrorCode>(["bad_version", "bad_nick", "nick_taken", "already_online", "bad_message"]);

export type LinkState = "lost" | "ok";

export class Connection {
  private ws: WebSocket | null = null;
  onMessage: (msg: ServerMsg) => void = () => {};
  /** Остаточно закрито: далі лише новий connect() (екран входу). */
  onClose: () => void = () => {};
  /** Зв'язок пропав («lost») / відновився («ok»); гра при цьому триває. */
  onState: (s: LinkState) => void = () => {};

  private nick = "";
  private token: string | undefined;
  /** Був хоч один welcome: гравець у грі, тож збій мережі — привід перепідключатись, а не виходити. */
  private established = false;
  /** Коли (performance.now) зв'язок пропав; 0 — зв'язок є. */
  private lostSince = 0;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private lastMsgAt = 0;
  private hooked = false;

  /** Скільки мс зв'язку немає (0 — є). Для напису «відновлюємо… N с». */
  get lostForMs(): number { return this.lostSince ? performance.now() - this.lostSince : 0; }

  /** Підключається і одразу надсилає логін. Reject — не вдалося підключитись (ще до welcome). */
  connect(nick: string, token: string | undefined): Promise<void> {
    this.shutdown();
    this.nick = nick;
    this.token = token;
    this.established = false;
    this.stopped = false;
    this.attempt = 0;
    this.lostSince = 0;
    this.hookBrowserEvents();
    this.watchTimer = setInterval(() => this.check(SILENCE_MS), 1000);
    return this.open();
  }

  send(msg: ClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  // ---------- Сокет -----------------------------------------------------------
  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}`);
      this.ws = ws;
      let opened = false;
      const dead = () => {
        clearTimeout(timer);
        if (this.ws !== ws) return; // застарілий сокет: його вже замінили
        this.detach(ws);
        if (!opened) reject(new Error("Не вдалося підключитися"));
        this.linkLost();
      };
      // Сокет, що завис у CONNECTING (немає мережі), без таймера висів би хвилинами.
      const timer = setTimeout(dead, CONNECT_TIMEOUT_MS);
      ws.onopen = () => {
        opened = true;
        clearTimeout(timer);
        this.lastMsgAt = performance.now();
        this.send({ t: "login", v: PROTOCOL_VERSION, nick: this.nick, token: this.token });
        resolve();
      };
      ws.onerror = () => { /* за ним завжди йде onclose */ };
      ws.onclose = dead;
      ws.onmessage = (e) => {
        this.lastMsgAt = performance.now();
        this.handle(ws, JSON.parse(e.data as string) as ServerMsg);
      };
    });
  }

  private handle(ws: WebSocket, msg: ServerMsg): void {
    if (msg.t === "welcome") {
      this.token = msg.token; // для наступних перепідключень
      this.established = true;
      this.attempt = 0;
      if (this.lostSince) { this.lostSince = 0; this.onState("ok"); }
    } else if (msg.t === "error" && this.established) {
      if (FATAL.has(msg.code)) {
        // Повторювати марно (наприклад, сервер оновили, і версія протоколу інша): показуємо причину й повертаємо на екран входу.
        this.onMessage(msg);
        this.shutdown();
        this.onClose();
        return;
      }
      // server_error / rate_limit: тимчасово — спробуємо ще раз.
      this.detach(ws);
      this.linkLost();
      return;
    }
    this.onMessage(msg);
  }

  /** Відчепити й закрити сокет так, щоб він більше нічого не викликав. */
  private detach(ws: WebSocket): void {
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    try { ws.close(); } catch { /* уже закритий */ }
    if (this.ws === ws) this.ws = null;
  }

  /** Повне зупинення: без перепідключення, без таймерів. */
  private shutdown(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.retryTimer = this.watchTimer = null;
    if (this.ws) this.detach(this.ws);
    this.lostSince = 0;
  }

  // ---------- Втрата зв'язку і повернення --------------------------------------
  private linkLost(): void {
    if (this.stopped) return;
    if (!this.established) { // ще не були в грі: це звичайна невдача входу, не перепідключаємось
      this.shutdown();
      this.onClose();
      return;
    }
    if (!this.lostSince) { this.lostSince = performance.now(); this.onState("lost"); }
    if (this.retryTimer) return;
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)]!;
    this.attempt++;
    this.retryTimer = setTimeout(() => this.retryNow(), delay);
  }

  private retryNow(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.stopped || this.ws) return;
    this.open().catch(() => { /* dead() уже запланував наступну спробу */ });
  }

  /** Сокет «відкритий», але сервер мовчить довше за limit — вважаємо мертвим і підключаємось заново. */
  private check(limit: number): void {
    if (this.stopped || !this.established) return;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (performance.now() - this.lastMsgAt <= limit) return;
    this.detach(ws);
    this.linkLost();
  }

  /** Підказки браузера: мережа могла змінитись — перевіряємо швидко, а якщо вже чекаємо повтору — пробуємо негайно. */
  private hint(): void {
    if (this.stopped || !this.established) return;
    if (this.lostSince) { this.attempt = 0; this.retryNow(); return; }
    this.check(SILENCE_HINT_MS);
    if (this.lostSince) this.retryNow(); // щойно виявили мертвий сокет — не чекаємо паузу, підключаємось одразу
  }

  private hookBrowserEvents(): void {
    if (this.hooked) return;
    this.hooked = true;
    window.addEventListener("online", () => this.hint());
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.hint(); });
    // Chrome на Android: подія зміни типу мережі (wifi <-> мобільна) — саме той випадок, коли сокет тихо вмирає.
    (navigator as unknown as { connection?: EventTarget }).connection?.addEventListener("change", () => this.hint());
  }
}
