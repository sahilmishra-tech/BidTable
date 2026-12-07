import dotenv from "dotenv";
dotenv.config({ path: process.env.DOTENV_PATH ?? "../.env" });
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import api from "./api.js";
import { getCorsOptions } from "./cors.js";
import { attachRealtime, restoreAuctionTimers } from "./realtime.js";

const required = ["MONGODB_URI", "JWT_SECRET"] as const;
for (const key of required) {
  if (!process.env[key]) throw new Error(`${key} is required.`);
}
if (process.env.JWT_SECRET!.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
const corsOptions = getCorsOptions();
const app = express();
const clientDist = resolve(dirname(fileURLToPath(import.meta.url)), "../../client/dist");
app.use(cors(corsOptions));
app.use(express.json({ limit: "100kb" }));
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api", api);
app.use(express.static(clientDist));
app.get("*", (req, res, next) => {
  if (req.path === "/api" || req.path.startsWith("/api/")) {
    res.status(404).json({ error: "API endpoint not found." });
    return;
  }
  res.sendFile(resolve(clientDist, "index.html"), (error) => {
    if (error) next(error);
  });
});
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const duplicateKey = typeof error === "object" && error !== null && "code" in error && error.code === 11000;
  const status = duplicateKey ? 409 : error instanceof mongoose.Error.VersionError ? 409 :
    error && typeof error === "object" && "status" in error ? Number(error.status) : 400;
  const message = duplicateKey ? "That username or room code is already in use." : error instanceof Error ? error.message : "Unexpected server error.";
  if (status >= 500) console.error(error);
  res.status(status).json({ error: message });
});

const server = createServer(app);
attachRealtime(server, corsOptions);
const port = Number(process.env.PORT ?? 4000);
await mongoose.connect(process.env.MONGODB_URI!);
await restoreAuctionTimers();
server.listen(port, () => console.log(`Auction API listening on ${port}`));
