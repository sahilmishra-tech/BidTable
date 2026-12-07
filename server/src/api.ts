import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import { z } from "zod";
import { requireAccount, requireAuth, signToken } from "./auth.js";
import {
  activePlayerCount, buildMarkdownExport, buildTournamentPrompt, claimPlayerSeat, closeCurrentPlayer, DEFAULT_BID_TIERS,
  DEFAULT_AUCTION_ROLE_ORDER, DomainError, finalizeTeams, manualEndAuction, nextAvailableAuctionPlayer, prepareAuctionSets, removePlayerSeat, respondToTrade, validateBid, validatePlayingXi, validateTrade
} from "./domain.js";
import type { RoomState, Team } from "./domain.js";
import { fingerprintPlayers, importPlayers } from "./csv.js";
import { FriendRequest, PlayerPool, Room, RoomInvite, User, type RoomDocument } from "./models.js";
import { publishBid, publishRoom, scheduleAuctionTimer } from "./realtime.js";
import { parseRoom, storeRoom } from "./persistence.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1_000_000 } });
const usernameSchema = z.string().trim().min(3).max(20).regex(/^[a-zA-Z0-9_]+$/, "Use 3–20 letters, numbers, or underscores.");
const idOf = (value: unknown) => String(value);
const pathParam = (value: string | string[] | undefined): string => Array.isArray(value) ? value[0] ?? "" : value ?? "";
const teamOf = (state: RoomState, participantId: string): Team => {
  const participant = state.participants.find((person) => person.userId === participantId);
  if (participant && (participant.seatRole ?? "player") !== "player") throw new DomainError("Spectators cannot manage a team. Ask the host to promote you when a seat opens.", 403);
  const team = participant?.team;
  if (!team) throw new DomainError("Choose a team before taking this action.", 403);
  return team;
};
const isHost = (state: RoomState, userId: string) => state.hostId === userId;
const getRoomDocument = async (code: string | string[]) => {
  const document = await Room.findOne({ code: pathParam(code).toUpperCase() });
  if (!document) throw new DomainError("Room not found.", 404);
  return document;
};
const ensureParticipant = (state: RoomState, userId: string) => {
  if (!state.participants.some((person) => person.userId === userId)) throw new DomainError("Join this room before viewing its state.", 403);
};
const broadcast = async (document: RoomDocument, state: RoomState) => {
  const saved = await storeRoom(document, state);
  publishRoom(saved.code, saved);
  return saved;
};

router.post("/auth/register", async (req, res, next) => {
  try {
    const body = z.object({ username: usernameSchema, password: z.string().min(10).max(128) }).parse(req.body);
    const username = body.username.toLowerCase();
    if (await User.exists({ username })) throw new DomainError("That username is already taken.", 409);
    const recoveryCode = randomBytes(9).toString("hex").toUpperCase();
    const user = await User.create({ username, passwordHash: await bcrypt.hash(body.password, 12), recoveryHash: await bcrypt.hash(recoveryCode, 12) });
    const identity = { id: idOf(user._id), username: user.username, guest: false };
    res.status(201).json({ token: signToken(identity), identity, recoveryCode });
  } catch (error) { next(error); }
});

router.post("/auth/login", async (req, res, next) => {
  try {
    const body = z.object({ username: usernameSchema, password: z.string().min(1) }).parse(req.body);
    const user = await User.findOne({ username: body.username.toLowerCase() });
    if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) throw new DomainError("Incorrect username or password.", 401);
    const identity = { id: idOf(user._id), username: user.username, guest: false };
    res.json({ token: signToken(identity), identity });
  } catch (error) { next(error); }
});

router.post("/auth/recover", async (req, res, next) => {
  try {
    const body = z.object({ username: usernameSchema, recoveryCode: z.string().min(1), newPassword: z.string().min(10).max(128) }).parse(req.body);
    const user = await User.findOne({ username: body.username.toLowerCase() });
    if (!user || !(await bcrypt.compare(body.recoveryCode.toUpperCase(), user.recoveryHash))) throw new DomainError("Invalid username or recovery code.", 401);
    user.passwordHash = await bcrypt.hash(body.newPassword, 12);
    await user.save();
    res.json({ message: "Password updated. Keep your recovery code safe." });
  } catch (error) { next(error); }
});

router.post("/auth/guest", (req, res, next) => {
  try {
    const suppliedName = typeof req.body.username === "string" ? req.body.username.trim() : "";
    const username = z.string().trim().min(2).max(24).parse(suppliedName || `Guest-${randomBytes(2).toString("hex")}`);
    const identity = { id: `guest:${randomUUID()}`, username, guest: true };
    res.status(201).json({ token: signToken(identity), identity });
  } catch (error) { next(error); }
});

router.get("/me", requireAuth, (req, res) => res.json({ identity: req.identity }));

router.get("/friends/search", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const query = String(req.query.username ?? "").trim().toLowerCase();
    if (query.length < 2) { res.json({ users: [] }); return; }
    const users = await User.find({ username: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" }, _id: { $ne: req.identity!.id } })
      .select("username").limit(10).lean();
    res.json({ users: users.map((user) => ({ id: idOf(user._id), username: user.username })) });
  } catch (error) { next(error); }
});

router.get("/friends", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const id = req.identity!.id;
    const user = await User.findById(id).select("friends").lean();
    const friends = user?.friends?.length ? await User.find({ _id: { $in: user.friends } }).select("username").lean() : [];
    const incoming = await FriendRequest.find({ to: id, status: "pending" }).lean();
    const outgoing = await FriendRequest.find({ from: id, status: "pending" }).lean();
    const lookup = async (records: typeof incoming) => Promise.all(records.map(async (record) => {
      const person = await User.findById(record.from).select("username").lean();
      return { id: idOf(record._id), userId: record.from, username: person?.username ?? "Unknown" };
    }));
    res.json({
      friends: friends.map((friend) => ({ id: idOf(friend._id), username: friend.username })),
      incoming: await lookup(incoming),
      outgoing: await Promise.all(outgoing.map(async (record) => ({ id: idOf(record._id), userId: record.to, username: (await User.findById(record.to).select("username").lean())?.username ?? "Unknown" })))
    });
  } catch (error) { next(error); }
});

router.post("/friends/requests", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const username = usernameSchema.parse(req.body.username).toLowerCase();
    const target = await User.findOne({ username });
    if (!target || idOf(target._id) === req.identity!.id) throw new DomainError("No matching account found.", 404);
    if ((await User.findById(req.identity!.id).select("friends").lean())?.friends.includes(idOf(target._id))) throw new DomainError("You are already friends.", 409);
    const prior = await FriendRequest.findOne({ $or: [{ from: req.identity!.id, to: idOf(target._id) }, { from: idOf(target._id), to: req.identity!.id }], status: "pending" });
    if (prior) throw new DomainError("A request already exists. Accept the incoming request or revoke your outgoing request.", 409);
    const record = await FriendRequest.create({ from: req.identity!.id, to: idOf(target._id), status: "pending" });
    res.status(201).json({ id: idOf(record._id), message: "Friend request sent." });
  } catch (error) { next(error); }
});

router.post("/friends/requests/:id/respond", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const action = z.enum(["accept", "decline", "revoke"]).parse(req.body.action);
    const record = await FriendRequest.findById(pathParam(req.params.id));
    if (!record || record.status !== "pending") throw new DomainError("Pending request not found.", 404);
    if (action === "revoke") {
      if (record.from !== req.identity!.id) throw new DomainError("Only the sender can revoke this request.", 403);
      await record.deleteOne();
    } else {
      if (record.to !== req.identity!.id) throw new DomainError("Only the recipient can respond to this request.", 403);
      record.status = action === "accept" ? "accepted" : "declined";
      await record.save();
      if (action === "accept") {
        await User.updateOne({ _id: record.from }, { $addToSet: { friends: record.to } });
        await User.updateOne({ _id: record.to }, { $addToSet: { friends: record.from } });
      }
    }
    res.json({ message: action === "accept" ? "Friend added." : `Request ${action}d.` });
  } catch (error) { next(error); }
});

router.get("/invites", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const invites = await RoomInvite.find({ toUserId: req.identity!.id, status: "pending" }).lean();
    res.json({ invites: invites.map((invite) => ({ id: idOf(invite._id), roomCode: invite.roomCode })) });
  } catch (error) { next(error); }
});

router.get("/player-pools", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const pools = await PlayerPool.find({ ownerId: req.identity!.id }).select("name source players createdAt").sort({ updatedAt: -1 }).lean();
    res.json({ pools: pools.map((pool) => ({ id: idOf(pool._id), name: pool.name, source: pool.source, playerCount: pool.players.length })) });
  } catch (error) { next(error); }
});

router.post("/rooms", requireAuth, async (req, res, next) => {
  try {
    const code = randomBytes(3).toString("hex").toUpperCase();
    const host = req.identity!;
    const room = await Room.create({
      code, hostId: host.id, phase: "lobby",
      settings: { minSquadSize: 11, maxSquadSize: 15, purse: 12000, timerSeconds: 10, auctionSetSize: 20, auctionRoleOrder: DEFAULT_AUCTION_ROLE_ORDER, bidTiers: DEFAULT_BID_TIERS, allowDuplicateTeams: false, roleRequirements: {} },
      participants: [{ userId: host.id, username: host.username, guest: host.guest }],
      players: [], currentBid: 0, trades: [], exportOptions: { impactPlayer: false, format: "round-robin" }
    });
    res.status(201).json({ room: parseRoom(room) });
  } catch (error) { next(error); }
});

router.get("/rooms/:code", requireAuth, async (req, res, next) => {
  try {
    const document = await getRoomDocument(req.params.code);
    const state = parseRoom(document);
    ensureParticipant(state, req.identity!.id);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/join", requireAuth, async (req, res, next) => {
  try {
    const document = await getRoomDocument(req.params.code);
    const state = parseRoom(document);
    let participant = state.participants.find((person) => person.userId === req.identity!.id);
    if (!participant) {
      participant = { userId: req.identity!.id, username: req.identity!.username, guest: req.identity!.guest, seatRole: "spectator" };
      state.participants.push(participant);
    }
    if (state.phase !== "complete" && (participant.seatRole ?? "player") === "spectator" && activePlayerCount(state) < 10) {
      if (participant.team || participant.formerTeamId || state.participants.some((person) => person.userId !== participant!.userId && (person.seatRole ?? "player") === "spectator" && person.team)) {
        claimPlayerSeat(state, participant.userId);
      }
      else if (state.phase === "lobby") participant.seatRole = "player";
    }
    await broadcast(document, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/participants/:userId/remove", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can remove a player.", 403);
    if (state.phase !== "lobby" && state.phase !== "auction") throw new DomainError("Players can only be removed before squad selection.");
    const target = state.participants.find((person) => person.userId === pathParam(req.params.userId));
    if (!target || target.userId === state.hostId) throw new DomainError("The host or an unknown room member cannot be removed.", 400);
    if ((target.seatRole ?? "player") !== "player") throw new DomainError("That member is already a spectator.");
    removePlayerSeat(state, target.userId);
    if (target.team && state.currentBidder === target.team.id && state.currentPlayerId) {
      const current = state.players.find((player) => player.id === state.currentPlayerId);
      state.currentBidder = undefined;
      state.currentBid = current?.basePrice ?? state.currentBid;
      state.endsAt = Date.now() + state.settings.timerSeconds * 1000;
    }
    const saved = await broadcast(doc, state);
    if (saved.phase === "auction") scheduleAuctionTimer(saved);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/participants/:userId/promote", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can promote a spectator.", 403);
    const target = state.participants.find((person) => person.userId === pathParam(req.params.userId));
    if (!target || (target.seatRole ?? "player") !== "spectator") throw new DomainError("Spectator not found.");
    claimPlayerSeat(state, target.userId);
    const saved = await broadcast(doc, state);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/seat/claim", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    const participant = state.participants.find((person) => person.userId === req.identity!.id);
    if (!participant) throw new DomainError("Join this room before claiming a player seat.", 403);
    if ((participant.seatRole ?? "player") !== "spectator") throw new DomainError("You already have a player seat.");
    claimPlayerSeat(state, participant.userId);
    const saved = await broadcast(doc, state);
    res.json({ room: saved });
  } catch (error) { next(error); }
});
router.put("/rooms/:code/settings", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can change room settings.", 403);
    if (state.phase !== "lobby") throw new DomainError("Settings are locked after the auction starts.");
    const body = z.object({
      minSquadSize: z.number().int().min(11).max(25),
      maxSquadSize: z.number().int().min(11).max(25),
      purse: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      timerSeconds: z.number().int().min(10).max(180),
      auctionSetSize: z.union([z.literal(10), z.literal(15), z.literal(20)]).default(20),
      auctionRoleOrder: z.array(z.enum(["Batters", "Bowlers", "Wicketkeepers", "All-rounders"]))
        .length(4).default(DEFAULT_AUCTION_ROLE_ORDER)
        .refine((roles) => new Set(roles).size === 4, "Each role must appear exactly once."),
      bidTiers: z.array(z.object({ below: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(), increment: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) })).min(1),
      allowDuplicateTeams: z.boolean(),
      roleRequirements: z.record(z.string(), z.number().int().min(0)).default({})
    }).parse(req.body);
    if (body.maxSquadSize < body.minSquadSize) throw new DomainError("Maximum squad size cannot be less than minimum.");
    if (!body.allowDuplicateTeams) {
      const selectedNames = state.participants.filter((person) => (person.seatRole ?? "player") === "player").map((person) => person.team?.name.toLowerCase()).filter((name): name is string => Boolean(name));
      if (new Set(selectedNames).size !== selectedNames.length) throw new DomainError("Duplicate team choices exist. Allow duplicates or resolve the names before saving.");
    }
    if (body.bidTiers.at(-1)?.below !== null || body.bidTiers.slice(0, -1).some((tier, index) => tier.below === null || (index > 0 && tier.below! <= body.bidTiers[index - 1].below!))) {
      throw new DomainError("Bid tiers must have increasing thresholds and end with an open-ended tier.");
    }
    state.settings = { ...state.settings, ...body };
    for (const participant of state.participants) {
      if (participant.team) participant.team.purse = body.purse;
    }
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.put("/rooms/:code/team", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (state.phase !== "lobby") throw new DomainError("Team choices close when the auction starts.");
    const name = z.string().trim().min(2).max(32).parse(req.body.name);
    const member = state.participants.find((person) => person.userId === req.identity!.id);
    if (!member) throw new DomainError("Join this room first.", 403);
    if ((member.seatRole ?? "player") !== "player") throw new DomainError("Spectators cannot choose a team until the host promotes them.", 403);
    const duplicate = state.participants.some((person) => person.userId !== req.identity!.id && (person.seatRole ?? "player") === "player" && person.team?.name.toLowerCase() === name.toLowerCase());
    if (duplicate && !state.settings.allowDuplicateTeams) throw new DomainError("That team name is already chosen in this room.");
    member.team = member.team ?? { id: randomUUID(), managerId: req.identity!.id, managerName: req.identity!.username, name, purse: state.settings.purse, squad: [], playingXi: [], xiLocked: false, locked: false };
    member.team.name = name;
    member.team.purse = state.settings.purse;
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/invite", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    ensureParticipant(state, req.identity!.id);
    if (state.phase !== "lobby") throw new DomainError("Room invitations close when the auction starts.");
    const username = usernameSchema.parse(req.body.username).toLowerCase();
    const user = await User.findOne({ username });
    if (!user) throw new DomainError("No registered account found. Share the room code or link for guests and unregistered users.", 404);
    if (state.participants.some((person) => person.userId === idOf(user._id))) throw new DomainError("That account is already in the room.");
    await RoomInvite.updateOne({ roomCode: state.code, toUserId: idOf(user._id) }, { $set: { fromUserId: req.identity!.id, status: "pending" } }, { upsert: true });
    res.status(201).json({ message: `Invitation sent to ${username}.` });
  } catch (error) { next(error); }
});

router.post("/invites/:id/accept", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const invite = await RoomInvite.findOne({ _id: pathParam(req.params.id), toUserId: req.identity!.id, status: "pending" });
    if (!invite) throw new DomainError("Invitation not found.", 404);
    const doc = await getRoomDocument(invite.roomCode);
    const state = parseRoom(doc);
    if (state.phase !== "lobby") throw new DomainError("This auction has already started.");
    if (!state.participants.some((person) => person.userId === req.identity!.id)) {
      state.participants.push({ userId: req.identity!.id, username: req.identity!.username, guest: false, seatRole: activePlayerCount(state) < 10 ? "player" : "spectator" });
    }
    invite.status = "accepted";
    await invite.save();
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/players/import", requireAuth, upload.single("file"), async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can import players.", 403);
    if (state.phase !== "lobby") throw new DomainError("Player pool is locked after auction start.");
    if (!req.file) throw new DomainError("Choose a CSV file.");
    const result = importPlayers(req.file.buffer.toString("utf8"));
    if (result.errors.length) { res.status(422).json({ errors: result.errors, players: result.players }); return; }
    state.players = result.players;
    state.playerSource = req.file.originalname;
    let savedPoolId: string | undefined;
    if (!req.identity!.guest) {
      const fingerprint = fingerprintPlayers(result.players);
      let pool = await PlayerPool.findOne({ ownerId: req.identity!.id, fingerprint });
      if (!pool) {
        const legacyPools = await PlayerPool.find({ ownerId: req.identity!.id, fingerprint: { $exists: false } }).select("players");
        pool = legacyPools.find((candidate) => fingerprintPlayers(candidate.players) === fingerprint) ?? null;
      }
      if (pool) {
        if (!pool.fingerprint) {
          pool.fingerprint = fingerprint;
          await pool.save();
        }
      } else {
        pool = await PlayerPool.create({ ownerId: req.identity!.id, name: req.file.originalname, source: req.file.originalname, players: result.players, fingerprint });
      }
      savedPoolId = idOf(pool._id);
      state.playerPoolId = savedPoolId;
    }
    await broadcast(doc, state);
    res.json({ room: state, imported: result.players.length, savedPoolId });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/player-pools/:poolId", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id) || state.phase !== "lobby") throw new DomainError("Only the host can select a reusable pool before the auction.", 403);
    const pool = await PlayerPool.findOne({ _id: pathParam(req.params.poolId), ownerId: req.identity!.id }).lean();
    if (!pool) throw new DomainError("Saved player pool not found.", 404);
    state.players = pool.players.map((player) => ({ ...player, capStatus: player.capStatus ?? "Unclassified", id: randomUUID(), state: "available" as const, soldTo: undefined, soldPrice: undefined }));
    state.playerSource = pool.source;
    state.playerPoolId = idOf(pool._id);
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.put("/rooms/:code/player-pool", requireAuth, requireAccount, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id) || state.phase !== "lobby") throw new DomainError("Only the host can save pool changes before the auction.", 403);
    if (!state.players.length) throw new DomainError("Import or select a player pool first.");
    const source = state.playerSource ?? "custom player pool";
    const pool = state.playerPoolId
      ? await PlayerPool.findOneAndUpdate({ _id: state.playerPoolId, ownerId: req.identity!.id }, { $set: { players: state.players, source } }, { new: true })
      : await PlayerPool.create({ ownerId: req.identity!.id, name: source, source, players: state.players });
    if (!pool) throw new DomainError("Reusable player pool not found.", 404);
    state.playerPoolId = idOf(pool._id);
    await broadcast(doc, state);
    res.json({ room: state, poolId: state.playerPoolId });
  } catch (error) { next(error); }
});

router.put("/rooms/:code/players/:playerId", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id) || state.phase !== "lobby") throw new DomainError("Only the host can edit the player pool before the auction.", 403);
    const player = state.players.find((item) => item.id === pathParam(req.params.playerId));
    if (!player) throw new DomainError("Player not found.", 404);
    const body = z.object({ name: z.string().trim().min(1), role: z.string().trim().min(1), capStatus: z.enum(["Capped", "Uncapped", "Unclassified"]), status: z.enum(["Indian", "Overseas"]), basePrice: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).parse(req.body);
    Object.assign(player, body);
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/start", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can start the auction.", 403);
    if (state.phase !== "lobby") throw new DomainError("The auction has already started.");
    const players = state.participants.filter((person) => (person.seatRole ?? "player") === "player");
    const teams = players.map((person) => person.team).filter(Boolean);
    if (!teams.length || teams.length !== players.length) throw new DomainError("Every player must choose a team.");
    if (!state.players.length) throw new DomainError("Import at least one valid player before starting.");
    state.players = prepareAuctionSets(state.players, state.settings.auctionSetSize, state.settings.auctionRoleOrder);
    const current = nextAvailableAuctionPlayer(state);
    if (!current) throw new DomainError("No available players remain.");
    state.settings.timerSeconds = Math.max(10, state.settings.timerSeconds);
    state.phase = "auction";
    state.currentPlayerId = current.id;
    current.state = "current";
    state.currentBid = current.basePrice;
    state.currentBidder = undefined;
    state.endsAt = Date.now() + state.settings.timerSeconds * 1000;
    const saved = await broadcast(doc, state);
    scheduleAuctionTimer(saved);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/auction/resume", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can resume the auction.", 403);
    if (state.phase !== "squads") throw new DomainError("Squad-correction bidding is available after the auction.");
    if (!state.participants.some((person) => (person.seatRole ?? "player") === "player" && person.team && !person.team.locked && person.team.squad.length < state.settings.maxSquadSize)) {
      throw new DomainError("No unlocked team has room for another player.");
    }
    const current = nextAvailableAuctionPlayer(state);
    if (!current) throw new DomainError("No available players remain for squad corrections.");
    state.phase = "auction";
    state.currentPlayerId = current.id;
    current.state = "current";
    state.currentBid = current.basePrice;
    state.currentBidder = undefined;
    state.endsAt = Date.now() + state.settings.timerSeconds * 1000;
    const saved = await broadcast(doc, state);
    scheduleAuctionTimer(saved);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/bid", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    const team = teamOf(state, req.identity!.id);
    const amount = z.number().int().parse(req.body.amount);
    if (!state.endsAt || state.endsAt <= Date.now()) throw new DomainError("The bidding window has ended. Wait for the next player.", 409);
    validateBid(state, team, amount);
    state.settings.timerSeconds = Math.max(10, state.settings.timerSeconds);
    const endsAt = Date.now() + state.settings.timerSeconds * 1000;
    const update = await Room.updateOne(
      { _id: doc._id, __v: doc.__v, phase: "auction", currentPlayerId: state.currentPlayerId, endsAt: { $gt: Date.now() } },
      { $set: { currentBid: amount, currentBidder: team.id, endsAt, settings: state.settings }, $inc: { __v: 1 } }
    );
    if (update.modifiedCount !== 1) throw new DomainError("The auction changed while your bid was being placed. Check the current bid and try again.", 409);
    state.currentBid = amount;
    state.currentBidder = team.id;
    state.endsAt = endsAt;
    const bid = { playerId: state.currentPlayerId!, amount, teamId: team.id, endsAt };
    publishBid(state.code, bid);
    scheduleAuctionTimer(state);
    res.json({ bid });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/end", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can end the auction.", 403);
    manualEndAuction(state);
    const saved = await broadcast(doc, state);
    scheduleAuctionTimer(saved);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/trades", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (state.phase !== "squads") throw new DomainError("Trades are available after the auction and before final lock.");
    const from = teamOf(state, req.identity!.id);
    if (from.locked) throw new DomainError("Your team is locked.");
    const toTeamId = z.string().parse(req.body.toTeamId);
    const trade = { fromTeamId: from.id, toTeamId, offeredPlayerId: z.string().parse(req.body.offeredPlayerId), requestedPlayerId: z.string().parse(req.body.requestedPlayerId), acceptedBy: [], status: "pending" as const };
    validateTrade(state, trade);
    state.trades.push(trade);
    await broadcast(doc, state);
    res.status(201).json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/trades/:index/respond", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (state.phase !== "squads") throw new DomainError("Trades close when final team validation is complete.");
    const trade = state.trades[Number(pathParam(req.params.index))];
    if (!trade || trade.status !== "pending") throw new DomainError("Pending trade not found.", 404);
    const action = z.enum(["accept", "decline"]).parse(req.body.action);
    respondToTrade(state, trade, req.identity!.id, action);
    const saved = await broadcast(doc, state);
    res.json({ room: saved });
  } catch (error) { next(error); }
});

router.put("/rooms/:code/xi", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (state.phase !== "squads") throw new DomainError("Playing XI selection begins after the auction.");
    const team = teamOf(state, req.identity!.id);
    const playerIds = z.array(z.string()).parse(req.body.playerIds);
    validatePlayingXi(team, playerIds, state.settings.roleRequirements);
    team.playingXi = playerIds;
    team.xiLocked = false;
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/lock", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (state.phase !== "squads") throw new DomainError("Teams can only be locked after the auction.");
    const team = teamOf(state, req.identity!.id);
    validatePlayingXi(team, team.playingXi, state.settings.roleRequirements);
    team.xiLocked = true;
    team.locked = true;
    await broadcast(doc, state);
    res.json({ room: state });
  } catch (error) { next(error); }
});

router.post("/rooms/:code/finalize", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    if (!isHost(state, req.identity!.id)) throw new DomainError("Only the host can run final validation.", 403);
    if (state.phase !== "squads") throw new DomainError("Final validation is available after the auction.");
    finalizeTeams(state);
    state.phase = "complete";
    const saved = await broadcast(doc, state);
    res.json({ room: saved, eligibleCount: saved.participants.filter((person) => (person.seatRole ?? "player") === "player" && person.team && !person.team.disqualifiedReason).length });
  } catch (error) { next(error); }
});

router.put("/rooms/:code/export-options", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    ensureParticipant(state, req.identity!.id);
    if (state.phase !== "complete") throw new DomainError("Export options are available after final validation.");
    state.exportOptions = z.object({ impactPlayer: z.boolean(), format: z.enum(["round-robin", "single-elimination", "double-elimination"]) }).parse(req.body);
    await broadcast(doc, state);
    res.json({ room: state, prompt: buildTournamentPrompt(state) });
  } catch (error) { next(error); }
});

router.get("/rooms/:code/export.md", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    ensureParticipant(state, req.identity!.id);
    if (state.phase !== "complete") throw new DomainError("Lock teams and run final validation before exporting.");
    res.type("text/markdown").attachment(`auction-${state.code}.md`).send(buildMarkdownExport(state));
  } catch (error) { next(error); }
});

router.get("/rooms/:code/export.pdf", requireAuth, async (req, res, next) => {
  try {
    const doc = await getRoomDocument(req.params.code);
    const state = parseRoom(doc);
    ensureParticipant(state, req.identity!.id);
    if (state.phase !== "complete") throw new DomainError("Lock teams and run final validation before exporting.");
    const PDFDocument = (await import("pdfkit")).default;
    const pdf = new PDFDocument({ margin: 48, size: "A4" });
    res.type("application/pdf").attachment(`auction-${state.code}.pdf`);
    pdf.pipe(res);
    pdf.fontSize(18).text(`IPL Auction Simulator — ${state.code}`);
    pdf.moveDown().fontSize(10).text(buildMarkdownExport(state), { width: 500 });
    pdf.end();
  } catch (error) { next(error); }
});

export default router;

export { getRoomDocument };
