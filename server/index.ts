// ============================================================================
// server/index.ts
// Точка входу сервера. Тут лише складання частин докупи.
// ============================================================================
import { config } from "./config.js";
import { createStore } from "./db/PlayerStore.js";
import { loadDoorState, saveDoorState } from "./game/DoorStore.js";
import { GameLoop } from "./game/GameLoop.js";
import { World } from "./game/World.js";
import { loadMap } from "./map/MapLoader.js";
import { GameServer } from "./network/GameServer.js";

const map = loadMap(config.serverMapPath);
console.log(`[map] ${map.name}: ${map.stats.solids} колізій, ${map.stats.transitions} зон переходів між поверхами, спавнів: ${map.spawns.length}`);

const openedDoors = loadDoorState(map, config.doorsStatePath);
console.log(`[doors] дверей у карті: ${map.doors.length}, відчинених зі збереженого стану: ${openedDoors}`);

const world = new World(map);
const store = createStore();
const server = new GameServer(world, store);

// Двері: змінився стан -> зберегли у файл і розіслали всім.
world.onDoorsChanged = () => { saveDoorState(map, config.doorsStatePath); server.broadcastDoors(); };

// Кожен тік: оновили світ -> розіслали знімок.
const loop = new GameLoop((now) => {
  world.update(now);
  server.broadcastSnapshot();
});

loop.start();
server.listen();

process.on("SIGTERM", () => { loop.stop(); server.close(); process.exit(0); });
