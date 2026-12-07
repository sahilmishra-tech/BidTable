import { describe, expect, it } from "vitest";
import {
  activePlayerCount, auctionSetForRole, buildMarkdownExport, buildTournamentPrompt, claimPlayerSeat, DEFAULT_AUCTION_ROLE_ORDER, DEFAULT_BID_TIERS, DomainError, finalizeTeams,
  manualEndAuction, prepareAuctionSets, removePlayerSeat, respondToTrade, validateBid, validatePlayingXi, validateTrade
} from "./domain.js";
import type { Player, RoomState, Team } from "./domain.js";

const player = (id: string, status: Player["status"] = "Indian"): Player => ({
  id, name: `Player ${id}`, role: "Batter", capStatus: "Capped", status, basePrice: 50, state: "sold", soldPrice: 50
});
const makeTeam = (id: string, squad: Player[]): Team => ({
  id, managerId: id, managerName: `Manager ${id}`, name: `Team ${id}`, purse: 5000,
  squad, playingXi: [], xiLocked: false, locked: false
});
const makeRoom = (teams: Team[] = []): RoomState => ({
  id: "room-id", code: "ABC123", hostId: "host", phase: "auction",
  settings: {
    minSquadSize: 11, maxSquadSize: 15, purse: 12000, timerSeconds: 5, auctionSetSize: 20, auctionRoleOrder: DEFAULT_AUCTION_ROLE_ORDER,
    bidTiers: DEFAULT_BID_TIERS, allowDuplicateTeams: false, roleRequirements: {}
  },
  participants: teams.map((team) => ({ userId: team.managerId, username: team.managerName, guest: false, team })),
  players: [{ ...player("auction"), state: "current" }], currentPlayerId: "auction",
  currentBid: 50, currentBidder: undefined, endsAt: Date.now() + 5000,
  trades: [], exportOptions: { impactPlayer: false, format: "round-robin" }, updatedAt: Date.now()
});

describe("auction validation", () => {
  it("groups players into role sets and randomizes players within each set", () => {
    const players = [player("batter-1"), player("bowler-1"), player("allrounder-1"), player("batter-2"), player("keeper", "Indian"), player("bowler-2")];
    players[0].role = "Batter";
    players[1].role = "Fast Bowler";
    players[2].role = "All-rounder";
    players[3].role = "Batter";
    players[3].capStatus = "Uncapped";
    players[4].role = "Wicketkeeper";
    players[5].role = "Spinner";
    const ordered = prepareAuctionSets(players, 20, DEFAULT_AUCTION_ROLE_ORDER, () => 0);

    expect(ordered.map((item) => auctionSetForRole(item.role, item.capStatus))).toEqual([
      "Capped Batters", "Capped Bowlers", "Capped Bowlers", "Capped Wicketkeepers", "Capped All-rounders", "Uncapped Batters"
    ]);
    expect(ordered.map((item) => item.id)).toEqual(["batter-1", "bowler-2", "bowler-1", "keeper", "allrounder-1", "batter-2"]);
  });

  it("cycles through role batches, skips empty roles, and finishes capped players before uncapped players", () => {
    const players = [
      ...Array.from({ length: 22 }, (_, index) => ({ ...player(`capped-batter-${index}`), role: "Batter" })),
      { ...player("capped-bowler"), role: "Fast Bowler" },
      { ...player("capped-allrounder"), role: "All-rounder" },
      { ...player("uncapped-batter"), role: "Batter", capStatus: "Uncapped" as const }
    ];
    const ordered = prepareAuctionSets(players, 10, DEFAULT_AUCTION_ROLE_ORDER, () => 0);
    const sets = ordered.map((item) => auctionSetForRole(item.role, item.capStatus));

    expect(sets.slice(0, 10).every((set) => set === "Capped Batters")).toBe(true);
    expect(sets.slice(10, 12)).toEqual(["Capped Bowlers", "Capped All-rounders"]);
    expect(sets.slice(12, 24).every((set) => set === "Capped Batters")).toBe(true);
    expect(sets.at(-1)).toBe("Uncapped Batters");
  });

  it("uses tiered IPL-style increments and requires the opening base bid", () => {
    const team = makeTeam("a", []);
    const room = makeRoom([team]);
    expect(() => validateBid(room, team, 50)).not.toThrow();
    expect(() => validateBid({ ...room, currentBid: 55, currentBidder: "a" }, team, 60)).toThrow("Wait for another team");
    expect(() => validateBid({ ...room, currentBidder: "other" }, team, 55)).not.toThrow();
    expect(() => validateBid({ ...room, currentBid: 100, currentBidder: "other" }, team, 105)).toThrow("next valid bid is 110");
    expect(() => validateBid({ ...room, currentBid: 500, currentBidder: "other" }, team, 525)).not.toThrow();
  });

  it("rejects bids exceeding purse, maximum squad size, and overseas limit", () => {
    const expensive = makeRoom([makeTeam("a", [])]);
    expensive.currentBid = 6000;
    expensive.currentBidder = "other";
    expect(() => validateBid(expensive, expensive.participants[0].team!, 6025)).toThrow("remaining purse");

    const full = makeRoom([makeTeam("b", Array.from({ length: 15 }, (_, i) => player(String(i))))]);
    full.currentBid = 50;
    expect(() => validateBid(full, full.participants[0].team!, 50)).toThrow("maximum size");

    const overseas = makeRoom([makeTeam("c", Array.from({ length: 6 }, (_, i) => player(String(i), "Overseas")))]);
    overseas.players[0].status = "Overseas";
    expect(() => validateBid(overseas, overseas.participants[0].team!, 50)).toThrow("6 overseas");
  });

  it("ends manually and marks a current player sold only when there is a bidder", () => {
    const team = makeTeam("a", []);
    const room = makeRoom([team]);
    room.currentBidder = team.id;
    manualEndAuction(room);
    expect(room.phase).toBe("squads");
    expect(team.squad).toHaveLength(1);
    expect(team.purse).toBe(4950);
    expect(room.currentPlayerId).toBeUndefined();
  });
});

describe("room player seats", () => {
  it("preserves a removed player's team and transfers it to a promoted spectator", () => {
    const team = makeTeam("a", [player("sold-player")]);
    team.purse = 4321;
    const room = makeRoom([team]);
    room.phase = "auction";
    room.participants.push({ userId: "replacement", username: "Replacement", guest: true, seatRole: "spectator", formerTeamId: "a" });

    removePlayerSeat(room, "a");
    expect(activePlayerCount(room)).toBe(0);
    expect(room.participants[0].team?.squad).toHaveLength(1);

    claimPlayerSeat(room, "replacement");
    expect(activePlayerCount(room)).toBe(1);
    expect(room.participants[0].team).toBeUndefined();
    expect(room.participants[0].formerTeamId).toBe("a");
    expect(room.participants[1].team?.id).toBe("a");
    expect(room.participants[1].team?.managerName).toBe("Replacement");
    expect(room.participants[1].team?.purse).toBe(4321);
  });

  it("caps active players at ten but permits spectators and returning managers", () => {
    const teams = Array.from({ length: 10 }, (_, index) => makeTeam(`team${index}`, []));
    const room = makeRoom(teams);
    room.participants.push({ userId: "spectator", username: "Spectator", guest: true, seatRole: "spectator" });
    expect(activePlayerCount(room)).toBe(10);
    expect(() => claimPlayerSeat(room, "spectator")).toThrow("All 10 player seats");

    removePlayerSeat(room, "team0");
    claimPlayerSeat(room, "team0");
    expect(activePlayerCount(room)).toBe(10);
    expect(room.participants.find((person) => person.userId === "team0")?.team?.id).toBe("team0");
  });
});

describe("squads, trades, and final validation", () => {
  it("limits a playing XI to four overseas players", () => {
    const team = makeTeam("a", Array.from({ length: 11 }, (_, i) => player(String(i), i < 5 ? "Overseas" : "Indian")));
    expect(() => validatePlayingXi(team, team.squad.map((item) => item.id))).toThrow("at most 4 overseas");
  });

  it("rejects trades that exceed overseas or squad-size constraints", () => {
    const from = makeTeam("from", [player("offered", "Overseas")]);
    const to = makeTeam("to", [player("requested"), ...Array.from({ length: 6 }, (_, i) => player(`overseas${i}`, "Overseas"))]);
    const room = makeRoom([from, to]);
    room.settings.minSquadSize = 1;
    const trade = { fromTeamId: "from", toTeamId: "to", offeredPlayerId: "offered", requestedPlayerId: "requested", acceptedBy: ["from"], status: "pending" as const };
    expect(() => validateTrade(room, trade)).toThrow("overseas limit");
    to.squad = [player("requested")];
    room.settings.minSquadSize = 11;
    expect(() => validateTrade(room, trade)).toThrow("squad size");
  });

  it("completes a trade only after both managers accept and allows either to reject", () => {
    const from = makeTeam("from", [player("offered")]);
    const to = makeTeam("to", [player("requested")]);
    const room = makeRoom([from, to]);
    room.settings.minSquadSize = 1;
    const trade: RoomState["trades"][number] = { fromTeamId: from.id, toTeamId: to.id, offeredPlayerId: "offered", requestedPlayerId: "requested", acceptedBy: [], status: "pending" };
    room.trades.push(trade);

    expect(() => respondToTrade(room, trade, "outsider", "accept")).toThrow("Only a manager in this trade");
    respondToTrade(room, trade, from.managerId, "accept");
    expect(trade.status).toBe("pending");
    expect(from.squad[0].id).toBe("offered");
    expect(() => respondToTrade(room, trade, from.managerId, "accept")).toThrow("already accepted");

    respondToTrade(room, trade, to.managerId, "accept");
    expect(trade.status).toBe("accepted");
    expect(from.squad[0].id).toBe("requested");
    expect(to.squad[0].id).toBe("offered");

    const rejected: RoomState["trades"][number] = { ...trade, acceptedBy: [], status: "pending" };
    room.trades.push(rejected);
    respondToTrade(room, rejected, from.managerId, "decline");
    expect(rejected.status).toBe("declined");
    expect(rejected.resolutionNote).toContain("Rejected by");
  });

  it("declines competing pending offers when the requested player is traded", () => {
    const firstManager = makeTeam("first", [player("first-offer")]);
    const targetManager = makeTeam("target", [player("target-player"), player("target-other")]);
    const otherManager = makeTeam("other", [player("other-offer")]);
    const room = makeRoom([firstManager, targetManager, otherManager]);
    room.settings.minSquadSize = 1;
    const winningOffer: RoomState["trades"][number] = { fromTeamId: "first", toTeamId: "target", offeredPlayerId: "first-offer", requestedPlayerId: "target-player", acceptedBy: [], status: "pending" };
    const competingOffer: RoomState["trades"][number] = { fromTeamId: "other", toTeamId: "target", offeredPlayerId: "other-offer", requestedPlayerId: "target-player", acceptedBy: [], status: "pending" };
    room.trades.push(winningOffer, competingOffer);

    respondToTrade(room, winningOffer, firstManager.managerId, "accept");
    respondToTrade(room, winningOffer, targetManager.managerId, "accept");

    expect(winningOffer.status).toBe("accepted");
    expect(competingOffer.status).toBe("declined");
    expect(competingOffer.resolutionNote).toContain("traded in another completed offer");
  });

  it("disqualifies underfilled and unlocked teams with clear reasons", () => {
    const team = makeTeam("a", [player("1")]);
    const room = makeRoom([team]);
    const result = finalizeTeams(room);
    expect(result[0].disqualifiedReason).toContain("minimum is 11");
    expect(result[0].disqualifiedReason).toContain("not locked");
  });

  it("explains when a squad cannot form an XI within the overseas limit", () => {
    const team = makeTeam("a", [
      ...Array.from({ length: 7 }, (_, i) => player(`overseas${i}`, "Overseas")),
      ...Array.from({ length: 4 }, (_, i) => player(`indian${i}`))
    ]);
    const room = makeRoom([team]);
    expect(finalizeTeams(room)[0].disqualifiedReason).toContain("cannot form a valid 11-player playing XI");
  });

  it("generates an external-AI prompt with eligible team count and options", () => {
    const eligible = makeTeam("a", []);
    eligible.squad = Array.from({ length: 11 }, (_, i) => player(String(i)));
    eligible.playingXi = eligible.squad.map((item) => item.id);
    eligible.xiLocked = true;
    const disqualified = makeTeam("b", []);
    disqualified.disqualifiedReason = "No valid XI.";
    const room = makeRoom([eligible, disqualified]);
    room.exportOptions = { impactPlayer: true, format: "single-elimination" };
    const prompt = buildTournamentPrompt(room);
    expect(prompt).toContain("Eligible team count: 1");
    expect(prompt).toContain("Impact Player: yes");
    expect(prompt).toContain("single-elimination");
    expect(prompt).toContain("external AI");
    expect(prompt).toContain("strictly impartial");
    expect(prompt).toContain("recent form");
    expect(prompt).toContain("performance under pressure");
    expect(prompt).toContain("high-stakes");
    expect(prompt).toContain("Never invent statistics");
    expect(prompt).toContain("Cite the source");
    expect(prompt).toContain("Player 0");
    expect(prompt).toContain("Playing XI: Player 0");
    expect(prompt).not.toContain("## Team b");
    expect(buildMarkdownExport(room)).toContain("## Prompt for an external AI");
    expect(buildMarkdownExport(room)).toContain("Eligible team count: 1");
    expect(buildMarkdownExport(room)).toContain("Bid increments:");
  });

  it("rejects a fifth overseas player in a playing XI with corrective guidance", () => {
    const team = makeTeam("a", Array.from({ length: 11 }, (_, i) => player(String(i), i < 5 ? "Overseas" : "Indian")));
    expect(() => validatePlayingXi(team, team.squad.map((item) => item.id))).toThrow(DomainError);
  });
});
