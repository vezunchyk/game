// ============================================================================
// server/network/GameServer.ts
// HTTP (віддає клієнта) + WebSocket (гра). Тут тільки "мережа": розібрати
// повідомлення, перевірити, передати у світ. Правил гри тут немає.
// ============================================================================
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { PROTOCOL_VERSION, TICK_RATE } from "../../shared/constants.js";
import type { ClientMsg, ErrorCode, ServerMsg } from "../../shared/protocol.js";
import { config } from "../config.js";
import type { PlayerStore } from "../db/PlayerStore.js";
import { sanitizeInput } from "../game/Movement.js";
import type { Player } from "../game/Player.js";
import type { World } from "../game/World.js";
import { authenticate } from "./Auth.js";
import { newSnapState, snapshotFor, wireEntries, type SnapState } from "./Snapshots.js";
import { createStaticHandler } from "./Static.js";

/** Стан одного підключення. */
interface Client {
  ws: WebSocket;
  player: Player | null;
  nick: string | null;
  loggingIn: boolean;
  msgCount: number; // повідомлень за поточну секунду
  alive: boolean; // чи був знак життя (повідомлення або pong) з минулої перевірки ping
  snap: SnapState; // що вже відправлено цьому клієнту (ніки, останній знімок)
}

export class GameServer {
  private http: http.Server;
  private wss: WebSocketServer;
  private clients = new Set<Client>();

  constructor(private readonly world: World, private readonly store: PlayerStore) {
    this.http = http.createServer(createStaticHandler(config.publicDir));
    this.wss = new WebSocketServer({ server: this.http, maxPayload: 1024 });
    this.wss.on("connection", (ws) => this.onConnection(ws));
    // Раз на секунду скидаємо лічильники спаму.
    setInterval(() => this.clients.forEach((c) => (c.msgCount = 0)), 1000);
    // Автозбереження позицій.
    setInterval(() => void this.saveAll(), config.autosaveMs);
    // Перевірка, що клієнт живий: після зміни мережі (вайфай -> мобільний) сокет може «висіти» відкритим, хоча клієнта вже нема.
    setInterval(() => this.pingAll(), config.pingIntervalMs);
    // Гравець без зв'язку не повернувся за паузу — світ його прибрав, зберігаємо позицію.
    this.world.onPlayerExpired = (p) => {
      console.log(`[expire] ${p.nick} (id ${p.id}) не повернувся`);
      void this.store.savePosition(p.nick, p.x, p.y).catch(console.error);
    };
  }

  /** Раз на pingIntervalMs: хто не подав знаку життя за цей період — закриваємо; решті шлемо ping (браузер відповість pong сам). */
  private pingAll(): void {
    for (const c of this.clients) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* сокет уже закривається */ }
    }
  }

  listen(): void {
    this.http.listen(config.port, () => console.log(`[server] http://localhost:${config.port}`));
  }

  close(): void {
    this.wss.close();
    this.http.close();
  }

  // ---------- Підключення ---------------------------------------------------
  private onConnection(ws: WebSocket): void {
    const client: Client = { ws, player: null, nick: null, loggingIn: false, msgCount: 0, alive: true, snap: newSnapState() };
    this.clients.add(client);

    // Якщо не залогінився вчасно — відключаємо.
    const loginTimer = setTimeout(() => { if (!client.player) ws.close(); }, config.loginTimeoutMs);

    ws.on("pong", () => { client.alive = true; });
    ws.on("message", (data) => {
      client.alive = true;
      if (++client.msgCount > config.maxMsgPerSecond) { this.fail(client, "rate_limit"); return; }
      let msg: ClientMsg;
      try { msg = JSON.parse(data.toString()); } catch { this.fail(client, "bad_message"); return; }
      void this.onMessage(client, msg);
    });

    ws.on("close", () => {
      clearTimeout(loginTimer);
      this.clients.delete(client);
      const p = client.player;
      client.player = null;
      if (!p) return; // не встиг залогінитись, або сесію вже підхопило нове підключення
      void this.store.savePosition(p.nick, p.x, p.y).catch(console.error);
      if (config.reconnectGraceMs <= 0) { this.world.removePlayer(p.id); return; }
      // Не прибираємо одразу: гравець стоїть у світі, поки не мине пауза; повернеться з токеном — продовжить з цього місця.
      p.inputX = 0; p.inputY = 0;
      p.disconnectedAt = Date.now();
      console.log(`[leave] ${p.nick} (id ${p.id}) — лишається у світі ${Math.round(config.reconnectGraceMs / 1000)} с`);
    });
    ws.on("error", () => ws.close());
  }

  private async onMessage(client: Client, msg: ClientMsg): Promise<void> {
    if (!msg || typeof msg !== "object") return this.fail(client, "bad_message");

    if (msg.t === "login") return this.onLogin(client, msg);

    if (msg.t === "input") {
      if (!client.player) return; // до логіну input ігноруємо
      // Тільки ЗАПИСУЄМО намір. Рухає гравця виключно ігровий цикл.
      const v = sanitizeInput(msg.dx, msg.dy);
      client.player.inputX = v.x;
      client.player.inputY = v.y;
      client.player.inputAt = Date.now();
      return;
    }
    if (msg.t === "door") {
      if (!client.player) return;
      if (typeof msg.id !== "string" || msg.id.length > 64 || typeof msg.open !== "boolean") return this.fail(client, "bad_message");
      this.world.setDoor(client.player, msg.id, msg.open); // змінився стан -> World викличе onDoorsChanged -> розсилка
      return;
    }
    this.fail(client, "bad_message");
  }

  private async onLogin(client: Client, msg: Extract<ClientMsg, { t: "login" }>): Promise<void> {
    if (client.player || client.loggingIn) return;
    if (msg.v !== PROTOCOL_VERSION) return this.fail(client, "bad_version");
    client.loggingIn = true;
    try {
      const auth = await authenticate(this.store, msg.nick, msg.token);
      if (!auth.ok) { client.loggingIn = false; return this.sendError(client, auth.code); }

      if (client.ws.readyState !== WebSocket.OPEN) return; // встиг відключитись

      // Один нік — одна сесія. Токен уже перевірено (authenticate), тож це той самий гравець: або він у паузі після розриву,
      // або старий сокет ще «висить» відкритим (зміна мережі). Підхоплюємо його гравця: той самий id і те саме місце.
      // Старе підключення закриваємо (так само, як вхід з другого пристрою).
      const existing = this.world.playerByNick(auth.record.nick);
      if (existing) {
        for (const c of this.clients) {
          if (c.player === existing) { c.player = null; c.ws.terminate(); }
        }
        existing.disconnectedAt = null;
        existing.inputX = 0; existing.inputY = 0;
        client.player = existing;
        this.send(client, { t: "welcome", id: existing.id, token: auth.token, tickRate: TICK_RATE });
        this.send(client, this.world.doorsMessage());
        console.log(`[rejoin] ${existing.nick} (id ${existing.id})`);
        return;
      }
      client.player = this.world.addPlayer(auth.record.nick, auth.record.x, auth.record.y);
      this.send(client, { t: "welcome", id: client.player.id, token: auth.token, tickRate: TICK_RATE });
      this.send(client, this.world.doorsMessage()); // які двері відчинені прямо зараз
      console.log(`[join] ${client.player.nick} (id ${client.player.id})`);
    } catch (e) {
      console.error("[login]", e);
      client.loggingIn = false;
      this.sendError(client, "server_error");
    }
  }

  // ---------- Розсилка ------------------------------------------------------
  /** Викликається після кожного тіка: кожному залогіненому — його знімок (лише гравці поблизу; нічого не змінилось — нічого). */
  broadcastSnapshot(): void {
    if (this.clients.size === 0) return;
    const entries = wireEntries(this.world.players.values());
    const now = Date.now();
    for (const c of this.clients) {
      if (!c.player || c.ws.readyState !== WebSocket.OPEN) continue;
      const payload = snapshotFor(entries, c.player.id, c.snap, this.world.tick, now);
      if (payload) c.ws.send(payload);
    }
  }

  /** Шле всім залогіненим поточний список відчинених дверей. */
  broadcastDoors(): void {
    const payload = JSON.stringify(this.world.doorsMessage());
    for (const c of this.clients) {
      if (c.player && c.ws.readyState === WebSocket.OPEN) c.ws.send(payload);
    }
  }

  private async saveAll(): Promise<void> {
    for (const c of this.clients) {
      if (c.player) await this.store.savePosition(c.player.nick, c.player.x, c.player.y).catch(console.error);
    }
  }

  private send(client: Client, msg: ServerMsg): void {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(msg));
  }
  private sendError(client: Client, code: ErrorCode): void { this.send(client, { t: "error", code }); }
  private fail(client: Client, code: ErrorCode): void { this.sendError(client, code); client.ws.close(); }
}
