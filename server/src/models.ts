import mongoose, { Schema, type HydratedDocument } from "mongoose";
import type { Player, RoomState } from "./domain.js";

type UserRecord = { username: string; passwordHash: string; recoveryHash: string; friends: string[] };
type FriendRequestRecord = { from: string; to: string; status: "pending" | "accepted" | "declined" };
type RoomInviteRecord = { roomCode: string; fromUserId: string; toUserId: string; status: "pending" | "accepted" | "declined" };
type PlayerPoolRecord = { ownerId: string; name: string; source: string; players: Player[]; fingerprint?: string };
export type StoredRoom = Omit<RoomState, "id" | "updatedAt"> & { createdAt?: Date; updatedAt?: Date };
export type RoomDocument = HydratedDocument<StoredRoom>;

const userSchema = new Schema({
  username: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  recoveryHash: { type: String, required: true },
  friends: { type: [String], default: [] }
}, { timestamps: true });

const friendRequestSchema = new Schema({
  from: { type: String, required: true },
  to: { type: String, required: true },
  status: { type: String, enum: ["pending", "accepted", "declined"], default: "pending" }
}, { timestamps: true, optimisticConcurrency: true });
friendRequestSchema.index({ from: 1, to: 1 }, { unique: true, partialFilterExpression: { status: "pending" } });

const roomInviteSchema = new Schema({
  roomCode: { type: String, required: true },
  fromUserId: { type: String, required: true },
  toUserId: { type: String, required: true },
  status: { type: String, enum: ["pending", "accepted", "declined"], default: "pending" }
}, { timestamps: true });
roomInviteSchema.index({ roomCode: 1, toUserId: 1 }, { unique: true });

const playerPoolSchema = new Schema({
  ownerId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  source: { type: String, required: true },
  players: { type: [Schema.Types.Mixed], default: [] },
  fingerprint: { type: String, index: true }
}, { timestamps: true });

const roomSchema = new Schema({
  code: { type: String, required: true, unique: true, index: true },
  hostId: { type: String, required: true },
  phase: { type: String, required: true },
  settings: { type: Schema.Types.Mixed, required: true },
  participants: { type: [Schema.Types.Mixed], default: [] },
  players: { type: [Schema.Types.Mixed], default: [] },
  playerSource: String,
  playerPoolId: String,
  currentPlayerId: String,
  currentBid: { type: Number, default: 0 },
  currentBidder: String,
  endsAt: Number,
  trades: { type: [Schema.Types.Mixed], default: [] },
  exportOptions: { type: Schema.Types.Mixed, default: { impactPlayer: false, format: "round-robin" } }
}, { timestamps: true, minimize: false, optimisticConcurrency: true });

export const User = (mongoose.models.User as mongoose.Model<UserRecord> | undefined) ?? mongoose.model<UserRecord>("User", userSchema);
export const Room = (mongoose.models.Room as mongoose.Model<StoredRoom> | undefined) ?? mongoose.model<StoredRoom>("Room", roomSchema);
export const FriendRequest = (mongoose.models.FriendRequest as mongoose.Model<FriendRequestRecord> | undefined) ?? mongoose.model<FriendRequestRecord>("FriendRequest", friendRequestSchema);
export const RoomInvite = (mongoose.models.RoomInvite as mongoose.Model<RoomInviteRecord> | undefined) ?? mongoose.model<RoomInviteRecord>("RoomInvite", roomInviteSchema);
export const PlayerPool = (mongoose.models.PlayerPool as mongoose.Model<PlayerPoolRecord> | undefined) ?? mongoose.model<PlayerPoolRecord>("PlayerPool", playerPoolSchema);
