// ============================================================================
// shared/protocol.ts
// Усі повідомлення між клієнтом і сервером. Тільки типи, без логіки.
//
// ВАЖЛИВО (сервер вирішує все): клієнт надсилає лише НАМІРИ (куди тисне
// джойстик), ніколи координати. Позицію, швидкість і колізії рахує сервер.
// ============================================================================

// ---------- Клієнт -> Сервер ------------------------------------------------

/** Вхід у гру. token потрібен, якщо цей нік уже реєструвався. */
export interface MsgLogin {
  t: "login";
  v: number; // PROTOCOL_VERSION
  nick: string;
  token?: string;
}

/**
 * Намір руху: напрямок на екрані, довжина 0..1 (аналоговий джойстик).
 * Це СТАН, а не команда "зробити крок": сервер просто запам'ятовує його
 * і сам рухає гравця в кожному тіку. Тому повторні повідомлення
 * не можуть прискорити персонажа.
 */
export interface MsgInput {
  t: "input";
  dx: number;
  dy: number;
}

/** Відчинити (open: true) або зачинити (open: false) двері id. Сервер перевіряє рівень і відстань; клієнт нічого не вирішує. */
export interface MsgDoor {
  t: "door";
  id: string;
  open: boolean;
}

export type ClientMsg = MsgLogin | MsgInput | MsgDoor;

// ---------- Сервер -> Клієнт ------------------------------------------------

export interface MsgWelcome {
  t: "welcome";
  id: number; // мій id в світі
  token: string; // секрет нікнейма: клієнт зберігає в браузері
  tickRate: number;
}

export type ErrorCode = "bad_version" | "bad_nick" | "nick_taken" | "already_online" | "bad_message" | "rate_limit" | "server_error";

export interface MsgError {
  t: "error";
  code: ErrorCode;
}

/** Один гравець у знімку: [id, x, y, level, dir, mv(0|1)]. Ніка тут нема — він приходить окремо раз (MsgSnapshot.n). */
export type WirePlayer = [number, number, number, number, number, number];

/** Стан одного гравця для малювання (клієнт збирає його з WirePlayer + ніка). */
export interface PlayerState {
  id: number;
  nick: string;
  x: number;
  y: number;
  level: number; // рівень (шару редактора): -1, 0, 1, 2... — порядок малювання і колізії
  dir: number; // Dir
  mv: boolean; // true — іде (грає анімація ходьби)
}

/**
 * Знімок світу для ОДНОГО клієнта: лише гравці поблизу (INTEREST_*) і я сам. Сервер не шле його, поки нічого не змінилось
 * (але не рідше ніж раз на SNAP_KEEPALIVE_MS). Нік кожного гравця приходить один раз у `n`, коли він уперше з'являється для цього клієнта.
 */
export interface MsgSnapshot {
  t: "snap";
  tick: number;
  p: WirePlayer[];
  n?: [number, string][];
}

/** Список ВІДЧИНЕНИХ дверей (id). Приходить після входу і при кожній зміні; усі інші двері зачинені. */
export interface MsgDoors {
  t: "doors";
  open: string[];
}

export type ServerMsg = MsgWelcome | MsgError | MsgSnapshot | MsgDoors;
