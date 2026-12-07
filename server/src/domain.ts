export type PlayerRole = string;
export type PlayerStatus = "Indian" | "Overseas";
export type PlayerCapStatus = "Capped" | "Uncapped" | "Unclassified";
export type RoomPhase = "lobby" | "auction" | "squads" | "complete";

export interface Player {
  id: string;
  name: string;
  role: PlayerRole;
  capStatus: PlayerCapStatus;
  status: PlayerStatus;
  basePrice: number;
  state: "available" | "current" | "sold" | "unsold";
  soldTo?: string;
  soldPrice?: number;
}

export interface Team {
  id: string;
  managerId: string;
  managerName: string;
  name: string;
  purse: number;
  squad: Player[];
  playingXi: string[];
  xiLocked: boolean;
  locked: boolean;
  disqualifiedReason?: string;
}

export interface Trade {
  fromTeamId: string;
  toTeamId: string;
  offeredPlayerId: string;
  requestedPlayerId: string;
  acceptedBy: string[];
  status: "pending" | "accepted" | "declined";
  resolutionNote?: string;
}

export interface BidTier {
  below: number | null;
  increment: number;
}

export type AuctionSet =
  | "Capped Batters" | "Capped Bowlers" | "Capped Wicketkeepers" | "Capped All-rounders" | "Capped Other"
  | "Uncapped Batters" | "Uncapped Bowlers" | "Uncapped Wicketkeepers" | "Uncapped All-rounders" | "Uncapped Other"
  | "Unclassified Batters" | "Unclassified Bowlers" | "Unclassified Wicketkeepers" | "Unclassified All-rounders" | "Unclassified Other";
export type AuctionRole = "Batters" | "Bowlers" | "Wicketkeepers" | "All-rounders";
export const DEFAULT_AUCTION_ROLE_ORDER: AuctionRole[] = ["Batters", "Bowlers", "Wicketkeepers", "All-rounders"];

export interface RoomState {
  id: string;
  code: string;
  hostId: string;
  phase: RoomPhase;
  settings: {
    minSquadSize: number;
    maxSquadSize: number;
    purse: number;
    timerSeconds: number;
    auctionSetSize: 10 | 15 | 20;
    auctionRoleOrder: AuctionRole[];
    bidTiers: BidTier[];
    allowDuplicateTeams: boolean;
    roleRequirements: Record<string, number>;
  };
  participants: Array<{ userId: string; username: string; guest: boolean; seatRole?: "player" | "spectator"; formerTeamId?: string; team?: Team }>;
  players: Player[];
  playerSource?: string;
  playerPoolId?: string;
  currentPlayerId?: string;
  currentBid: number;
  currentBidder?: string;
  endsAt?: number;
  trades: Trade[];
  exportOptions: { impactPlayer: boolean; format: "round-robin" | "single-elimination" | "double-elimination" };
  updatedAt: number;
}

export class DomainError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

export function activePlayerCount(room: RoomState): number {
  return room.participants.filter((person) => (person.seatRole ?? "player") === "player").length;
}

export function auctionSetForRole(role: string, capStatus: PlayerCapStatus = "Unclassified"): AuctionSet {
  const normalizedRole = role.toLowerCase().replace(/[^a-z]/g, "");
  const playerRole = normalizedRole.includes("allround") || normalizedRole === "ar" ? "All-rounders"
    : normalizedRole.includes("wicket") || normalizedRole.includes("keeper") || normalizedRole.startsWith("wk") ? "Wicketkeepers"
      : normalizedRole.includes("bowl") || normalizedRole.includes("spin") || normalizedRole.includes("pace") ? "Bowlers"
        : normalizedRole.includes("batt") ? "Batters" : "Other";
  return `${capStatus} ${playerRole}` as AuctionSet;
}

export function prepareAuctionSets(
  players: Player[],
  batchSize = 20,
  roleOrder: AuctionRole[] = DEFAULT_AUCTION_ROLE_ORDER,
  random: () => number = Math.random
): Player[] {
  const capStatuses = ["Capped", "Uncapped", "Unclassified"] as const;
  const roles = [...roleOrder, "Other"] as const;
  const playersByStatusAndRole = new Map<string, Player[]>();
  for (const capStatus of capStatuses) for (const role of roles) playersByStatusAndRole.set(`${capStatus} ${role}`, []);
  for (const player of players) playersByStatusAndRole.get(auctionSetForRole(player.role, player.capStatus))!.push(player);

  const ordered: Player[] = [];
  for (const capStatus of capStatuses) {
    const groups = roles.map((role) => {
      const members = playersByStatusAndRole.get(`${capStatus} ${role}` as AuctionSet)!;
      for (let index = members.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(random() * (index + 1));
        [members[index], members[swapIndex]] = [members[swapIndex], members[index]];
      }
      return members;
    });
    const batchCount = Math.max(0, ...groups.map((group) => Math.ceil(group.length / batchSize)));
    for (let batch = 0; batch < batchCount; batch += 1) {
      for (const group of groups) ordered.push(...group.slice(batch * batchSize, (batch + 1) * batchSize));
    }
  }
  return ordered;
}

export function nextAvailableAuctionPlayer(room: RoomState): Player | undefined {
  const teamCanBid = room.participants.some((person) =>
    (person.seatRole ?? "player") === "player" && person.team && !person.team.locked && person.team.squad.length < room.settings.maxSquadSize
  );
  return teamCanBid ? room.players.find((player) => player.state === "available") : undefined;
}

export function removePlayerSeat(room: RoomState, userId: string): void {
  const participant = room.participants.find((person) => person.userId === userId);
  if (!participant || (participant.seatRole ?? "player") !== "player") throw new DomainError("Player not found.");
  participant.seatRole = "spectator";
  participant.formerTeamId = participant.team?.id;
}

export function claimPlayerSeat(room: RoomState, userId: string): void {
  if (room.phase === "complete") throw new DomainError("The room is already finalized.");
  if (activePlayerCount(room) >= 10) throw new DomainError("All 10 player seats are currently occupied.");
  const participant = room.participants.find((person) => person.userId === userId);
  if (!participant || (participant.seatRole ?? "player") !== "spectator") throw new DomainError("Spectator not found.");
  if (!participant.team && !participant.formerTeamId && room.phase !== "lobby") {
    const openTeam = room.participants.some((person) => person.userId !== userId && (person.seatRole ?? "player") === "spectator" && person.team);
    if (!openTeam) throw new DomainError("There is no vacated team for this spectator to take over.");
  }
  const team = participant.team ?? (participant.formerTeamId
    ? room.participants.find((person) => person.userId !== userId && person.team?.id === participant.formerTeamId)?.team
    : room.participants.find((person) => person.userId !== userId && (person.seatRole ?? "player") === "spectator" && person.team)?.team);
  const previousOwner = team && room.participants.find((person) => person.userId !== userId && person.team?.id === team.id);
  if (previousOwner && team) {
    previousOwner.team = undefined;
    previousOwner.formerTeamId = team.id;
  }
  if (team) {
    team.managerId = participant.userId;
    team.managerName = participant.username;
    participant.team = team;
    participant.formerTeamId = team.id;
  }
  participant.seatRole = "player";
}

export const DEFAULT_BID_TIERS: BidTier[] = [
  { below: 100, increment: 5 },
  { below: 200, increment: 10 },
  { below: 500, increment: 20 },
  { below: null, increment: 25 }
];

export function bidIncrement(currentBid: number, tiers = DEFAULT_BID_TIERS): number {
  const tier = tiers.find((item) => item.below === null || currentBid < item.below);
  if (!tier) throw new DomainError("Bid increment settings are invalid.", 409);
  return tier.increment;
}

export function validateBid(room: RoomState, team: Team, amount: number): void {
  if (room.phase !== "auction" || !room.currentPlayerId) throw new DomainError("There is no active auction bid.");
  if (team.locked) throw new DomainError("Your team is locked and cannot bid.");
  if (room.currentBidder === team.id) throw new DomainError("Your team is leading. Wait for another team to bid before raising your offer.");
  if (!Number.isSafeInteger(amount) || amount < room.currentBid) throw new DomainError("A bid must be a whole-lakh amount at or above the current bid.");
  const expected = room.currentBidder ? room.currentBid + bidIncrement(room.currentBid, room.settings.bidTiers) : room.currentBid;
  if (amount !== expected) throw new DomainError(`The next valid bid is ${expected} lakhs.`);
  if (amount > team.purse) throw new DomainError("This bid exceeds your remaining purse.");
  if (team.squad.length >= room.settings.maxSquadSize) throw new DomainError("Your squad has reached its maximum size.");
  const player = room.players.find((item) => item.id === room.currentPlayerId);
  if (!player || player.state !== "current") throw new DomainError("The current player is no longer available.");
  if (player.status === "Overseas" && team.squad.filter((item) => item.status === "Overseas").length >= 6) {
    throw new DomainError("Your squad already has the maximum of 6 overseas players.");
  }
}

export function closeCurrentPlayer(room: RoomState, sold: boolean): void {
  const player = room.players.find((item) => item.id === room.currentPlayerId);
  if (!player) return;
  if (sold && room.currentBidder) {
    const team = room.participants.find((member) => member.team?.id === room.currentBidder)?.team;
    if (!team) throw new DomainError("Winning team could not be found.", 409);
    if (team.purse < room.currentBid) throw new DomainError("Winning bid exceeds the remaining purse.", 409);
    player.state = "sold";
    player.soldTo = team.id;
    player.soldPrice = room.currentBid;
    team.squad.push({ ...player });
    team.purse -= room.currentBid;
  } else {
    player.state = "unsold";
  }
  room.currentPlayerId = undefined;
  room.currentBid = 0;
  room.currentBidder = undefined;
  room.endsAt = undefined;
}

export function manualEndAuction(room: RoomState): void {
  if (room.phase !== "auction") throw new DomainError("The auction is not running.");
  closeCurrentPlayer(room, Boolean(room.currentBidder));
  room.phase = "squads";
}

export function validateTrade(room: RoomState, trade: RoomState["trades"][number]): void {
  const from = room.participants.find((person) => person.team?.id === trade.fromTeamId)?.team;
  const to = room.participants.find((person) => person.team?.id === trade.toTeamId)?.team;
  if (!from || !to || from.id === to.id) throw new DomainError("Both trade teams must be different teams in this room.");
  if (from.locked || to.locked) throw new DomainError("Both teams must be unlocked to trade.");
  const offered = from.squad.find((player) => player.id === trade.offeredPlayerId);
  const requested = to.squad.find((player) => player.id === trade.requestedPlayerId);
  if (!offered || !requested) throw new DomainError("Each team must own the player it offers or requests.");
  const fromSquad = from.squad.filter((player) => player.id !== offered.id).concat(requested);
  const toSquad = to.squad.filter((player) => player.id !== requested.id).concat(offered);
  for (const [team, squad] of [[from, fromSquad], [to, toSquad]] as const) {
    if (squad.length < room.settings.minSquadSize || squad.length > room.settings.maxSquadSize) {
      throw new DomainError(`${team.name} would violate the configured squad size.`);
    }
    if (squad.filter((player) => player.status === "Overseas").length > 6) {
      throw new DomainError(`${team.name} would exceed the 6-player overseas limit.`);
    }
  }
}

export function respondToTrade(room: RoomState, trade: Trade, userId: string, action: "accept" | "decline"): void {
  if (trade.status !== "pending") throw new DomainError("This trade is no longer pending.", 409);
  const from = room.participants.find((person) => person.team?.id === trade.fromTeamId);
  const to = room.participants.find((person) => person.team?.id === trade.toTeamId);
  if (!from?.team || !to?.team || (from.seatRole ?? "player") !== "player" || (to.seatRole ?? "player") !== "player") {
    throw new DomainError("Both trade managers must still have player seats.", 409);
  }
  if (userId !== from.userId && userId !== to.userId) throw new DomainError("Only a manager in this trade can respond.", 403);

  if (action === "decline") {
    trade.status = "declined";
    trade.resolutionNote = `Rejected by ${room.participants.find((person) => person.userId === userId)?.username ?? "a manager"}.`;
    return;
  }
  if (trade.acceptedBy.includes(userId)) throw new DomainError("You have already accepted this trade.", 409);

  validateTrade(room, trade);
  trade.acceptedBy.push(userId);
  if (!trade.acceptedBy.includes(from.userId) || !trade.acceptedBy.includes(to.userId)) return;

  const offered = from.team.squad.find((player) => player.id === trade.offeredPlayerId)!;
  const requested = to.team.squad.find((player) => player.id === trade.requestedPlayerId)!;
  from.team.squad = from.team.squad.filter((player) => player.id !== offered.id).concat(requested);
  to.team.squad = to.team.squad.filter((player) => player.id !== requested.id).concat(offered);
  from.team.playingXi = from.team.playingXi.filter((id) => id !== offered.id);
  to.team.playingXi = to.team.playingXi.filter((id) => id !== requested.id);
  from.team.xiLocked = false;
  to.team.xiLocked = false;
  trade.status = "accepted";
  trade.resolutionNote = undefined;

  const tradedPlayerIds = new Set([offered.id, requested.id]);
  for (const otherTrade of room.trades) {
    if (otherTrade === trade || otherTrade.status !== "pending") continue;
    if (tradedPlayerIds.has(otherTrade.offeredPlayerId) || tradedPlayerIds.has(otherTrade.requestedPlayerId)) {
      otherTrade.status = "declined";
      otherTrade.resolutionNote = "A player in this proposal was traded in another completed offer.";
    }
  }
}

export function validatePlayingXi(team: Team, playerIds: string[], roleRequirements: Record<string, number> = {}): void {
  if (team.locked) throw new DomainError("This team is locked.");
  if (playerIds.length !== 11 || new Set(playerIds).size !== 11) throw new DomainError("Select exactly 11 different squad players.");
  if (playerIds.some((id) => !team.squad.some((player) => player.id === id))) throw new DomainError("Every playing XI player must belong to this squad.");
  if (team.squad.filter((player) => playerIds.includes(player.id) && player.status === "Overseas").length > 4) {
    throw new DomainError("A playing XI can contain at most 4 overseas players. Remove an overseas selection or trade for an Indian player.");
  }
  for (const [role, minimum] of Object.entries(roleRequirements)) {
    if (team.squad.filter((player) => playerIds.includes(player.id) && player.role === role).length < minimum) {
      throw new DomainError(`The XI needs at least ${minimum} ${role} player(s).`);
    }
  }
}

export function finalizeTeams(room: RoomState): Team[] {
  const teams = room.participants.filter((member) => (member.seatRole ?? "player") === "player").map((member) => member.team).filter((team): team is Team => Boolean(team));
  for (const team of teams) {
    const reasons: string[] = [];
    if (team.squad.length < room.settings.minSquadSize) reasons.push(`Squad has ${team.squad.length}; minimum is ${room.settings.minSquadSize}.`);
    if (team.squad.length > room.settings.maxSquadSize) reasons.push(`Squad exceeds maximum ${room.settings.maxSquadSize}.`);
    if (team.squad.filter((player) => player.status === "Overseas").length > 6) reasons.push("Squad exceeds the 6-player overseas limit.");
    if (team.squad.length < 11 || team.squad.filter((player) => player.status === "Indian").length < 7) {
      reasons.push("Squad cannot form a valid 11-player playing XI with at most 4 overseas players.");
    }
    for (const [role, minimum] of Object.entries(room.settings.roleRequirements)) {
      if (team.squad.filter((player) => player.role === role).length < minimum) {
        reasons.push(`Squad cannot meet the configured ${role} playing XI minimum of ${minimum}.`);
      }
    }
    if (!team.locked || !team.xiLocked || team.playingXi.length !== 11 || new Set(team.playingXi).size !== 11) reasons.push("Playing XI is not locked with exactly 11 different players.");
    else if (team.playingXi.some((id) => !team.squad.some((player) => player.id === id))) reasons.push("Playing XI contains players outside the squad.");
    else if (team.playingXi.filter((id) => team.squad.find((player) => player.id === id)?.status === "Overseas").length > 4) reasons.push("Playing XI exceeds the 4-player overseas limit.");
    if (team.playingXi.length === 11) {
      for (const [role, minimum] of Object.entries(room.settings.roleRequirements)) {
        if (team.playingXi.filter((id) => team.squad.find((player) => player.id === id)?.role === role).length < minimum) {
          reasons.push(`Playing XI is below the configured ${role} minimum of ${minimum}.`);
        }
      }
    }
    team.disqualifiedReason = reasons.length ? reasons.join(" ") : undefined;
  }
  return teams;
}

export function buildTournamentPrompt(room: RoomState): string {
  const teams = room.participants.filter((person) => (person.seatRole ?? "player") === "player").map((person) => person.team).filter((team): team is Team => Boolean(team));
  const eligible = teams.filter((team) => !team.disqualifiedReason);
  const roleRequirements = Object.entries(room.settings.roleRequirements).map(([role, minimum]) => `${role}: ${minimum}`).join(", ") || "disabled";
  const rules = `Tournament format: ${room.exportOptions.format}. Impact Player: ${room.exportOptions.impactPlayer ? "yes" : "no"}. Configured role requirements: ${roleRequirements}.`;
  const teamDetails = eligible.map((team) => {
    const squad = team.squad.map((player) => `${player.name} (${player.role}, ${player.status})`).join(", ");
    const xi = team.playingXi.map((id) => team.squad.find((player) => player.id === id)?.name).filter(Boolean).join(", ");
    return `## ${team.name}\nSquad: ${squad}\nPlaying XI: ${xi}`;
  }).join("\n\n");
  return `You are an external AI asked to produce a professional, evidence-led simulation of a fictional cricket tournament. Be strictly impartial and apply the same transparent evaluation criteria to every team and player; do not favor a franchise, manager, nationality, reputation, or personal preference. Do not claim this app has run or simulated matches. Use only the teams and players listed below, and clearly explain assumptions.\n\nBase player evaluations and match outcomes on verifiable cricket statistics, giving appropriate weight to recent form, performance under pressure, and performance in high-stakes or "big match" situations. Consider relevant evidence such as recent innings/spells and season-level performance, as well as comparable knockout, final, chase, or other pressure-situation records where available. Account for sample size, role, opposition, venue/conditions, and format when comparing players. Cite the source and time period for factual statistics where possible. Never invent statistics, citations, injuries, or current-form information: if reliable or sufficiently recent data is unavailable, state that limitation and avoid unsupported conclusions. Distinguish measured statistical evidence from estimates and narrative judgment.\n\nUse the selected tournament format and rules, the locked playing XIs and squads, and the eligible team count below. Provide a concise methodology, evidence-based team and key-player assessments, a match-by-match account, and final standings. Keep the tone neutral, analytical, and professional.\n\nEligible team count: ${eligible.length}\n${rules}\n\n${teamDetails}`;
}

export function buildMarkdownExport(room: RoomState): string {
  const teams = room.participants.filter((person) => (person.seatRole ?? "player") === "player").map((person) => person.team).filter((team): team is Team => Boolean(team));
  const eligible = teams.filter((team) => !team.disqualifiedReason);
  const details = teams.map((team) => {
    const squad = team.squad.map((player) => `- ${player.name} — ${player.role}, ${player.status}, ${player.soldPrice ?? 0} lakhs`).join("\n") || "- No players";
    const xi = team.playingXi.map((id) => team.squad.find((player) => player.id === id)?.name).filter(Boolean).join(", ") || "Not locked";
    return `## ${team.name}${team.disqualifiedReason ? " — DISQUALIFIED" : ""}\nManager: ${team.managerName}\nRemaining purse: ${team.purse} lakhs\nReason: ${team.disqualifiedReason ?? "Eligible"}\n\n### Squad\n${squad}\n\n### Playing XI\n${xi}`;
  }).join("\n\n");
  const tiers = room.settings.bidTiers.map((tier, index) => {
    const previous = index > 0 ? room.settings.bidTiers[index - 1].below : null;
    const range = tier.below === null ? `${previous ?? 0}+ lakhs` : previous === null ? `below ${tier.below} lakhs` : `${previous}–${tier.below} lakhs`;
    return `${range}: +${tier.increment} lakhs`;
  }).join("; ");
  const roleRequirements = Object.entries(room.settings.roleRequirements).map(([role, minimum]) => `${role}: ${minimum}`).join(", ") || "Disabled";
  return `# IPL Auction Simulator — ${room.code}\n\n## Room settings\n- Minimum squad: ${room.settings.minSquadSize}\n- Maximum squad: ${room.settings.maxSquadSize}\n- Starting purse: ${room.settings.purse} lakhs\n- Bid timer: ${room.settings.timerSeconds}s\n- Bid increments: ${tiers}\n- Duplicate team names: ${room.settings.allowDuplicateTeams ? "Allowed" : "Not allowed"}\n- Role requirements: ${roleRequirements}\n- Player pool source: ${room.playerSource ?? "Not recorded"}\n- Eligible teams: ${eligible.length}\n- Tournament format: ${room.exportOptions.format}\n- Impact Player: ${room.exportOptions.impactPlayer ? "Yes" : "No"}\n\n${details}\n\n## Prompt for an external AI (not simulated by this app)\n\n${buildTournamentPrompt(room)}\n`;
}
