import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import type { getCorsOptions } from "./cors.js";
import type { RoomState } from "./domain.js";
import { closeCurrentPlayer } from "./domain.js";
import { Room } from "./models.js";
import { parseRoom, storeRoom } from "./persistence.js";

let io: Server;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const clocks = new Map<string, ReturnType<typeof setInterval>>();

export function publishRoom(code: string, room: RoomState): void {
  io?.to(code).emit("room:state", room);
}

function stopTimers(code: string): void {
  const timer = timers.get(code);
  if (timer) clearTimeout(timer);
  timers.delete(code);
  const clock = clocks.get(code);
  if (clock) clearInterval(clock);
  clocks.delete(code);
}

export function scheduleAuctionTimer(room: RoomState): void {
  stopTimers(room.code);
  if (room.phase !== "auction" || !room.endsAt) return;
  clocks.set(room.code, setInterval(() => {
    io?.to(room.code).emit("auction:clock", Math.max(0, Math.ceil((room.endsAt! - Date.now()) / 1000)));
  }, 250));
  timers.set(room.code, setTimeout(async () => {
    try {
      const doc = await Room.findOne({ code: room.code });
      if (!doc) return;
      const current = parseRoom(doc);
      if (current.phase !== "auction" || !current.endsAt || current.endsAt > Date.now()) return;
      closeCurrentPlayer(current, Boolean(current.currentBidder));
      const next = current.players.find((player) => player.state === "available" && current.participants.some((person) => (person.seatRole ?? "player") === "player" && person.team && !person.team.locked && person.team.squad.length < current.settings.maxSquadSize));
      if (next) {
        next.state = "current";
        current.currentPlayerId = next.id;
        current.currentBid = next.basePrice;
        current.currentBidder = undefined;
        current.endsAt = Date.now() + current.settings.timerSeconds * 1000;
      } else {
        current.phase = "squads";
      }
      const saved = await storeRoom(doc, current);
      publishRoom(saved.code, saved);
      scheduleAuctionTimer(saved);
    } catch (error) {
      console.error("Auction timer failed:", error);
    }
  }, Math.max(0, room.endsAt - Date.now())));
}

export function attachRealtime(server: HttpServer, corsOptions: ReturnType<typeof getCorsOptions>): void {
  io = new Server(server, { cors: corsOptions });
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      if (typeof token !== "string") throw new Error("Missing session.");
      socket.data.identity = jwt.verify(token, process.env.JWT_SECRET!);
      next();
    } catch {
      next(new Error("Your session expired. Reconnect after signing in."));
    }
  });
  io.on("connection", (socket) => {
    socket.on("room:join", async (code: string, callback?: (response: unknown) => void) => {
      try {
        const roomCode = String(code).toUpperCase();
        const doc = await Room.findOne({ code: roomCode });
        if (!doc) throw new Error("Room not found.");
        const room = parseRoom(doc);
        if (!room.participants.some((person) => person.userId === socket.data.identity.id)) throw new Error("Join this room before connecting.");
        await socket.join(roomCode);
        socket.emit("room:state", room);
        if (callback) callback({ ok: true });
      } catch (error) {
        if (callback) callback({ error: error instanceof Error ? error.message : "Unable to join room." });
      }
    });
    socket.on("disconnect", () => {
      // Participants and host ownership remain in MongoDB so reconnecting does not lose room state.
    });
  });
}

export async function restoreAuctionTimers(): Promise<void> {
  const rooms = await Room.find({ phase: "auction", endsAt: { $exists: true } });
  for (const doc of rooms) scheduleAuctionTimer(parseRoom(doc));
}
