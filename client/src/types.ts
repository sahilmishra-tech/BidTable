export type Player = { id: string; name: string; role: string; capStatus: "Capped" | "Uncapped" | "Unclassified"; status: "Indian" | "Overseas"; basePrice: number; state: "available" | "current" | "sold" | "unsold"; soldTo?: string; soldPrice?: number };
export type Team = { id: string; managerId: string; managerName: string; name: string; purse: number; squad: Player[]; playingXi: string[]; xiLocked: boolean; locked: boolean; disqualifiedReason?: string };
export type Room = {
  id: string; code: string; hostId: string; phase: "lobby" | "auction" | "squads" | "complete";
  settings: { minSquadSize: number; maxSquadSize: number; purse: number; timerSeconds: number; auctionSetSize: 10 | 15 | 20; auctionRoleOrder: ("Batters" | "Bowlers" | "Wicketkeepers" | "All-rounders")[]; bidTiers: { below: number | null; increment: number }[]; allowDuplicateTeams: boolean; roleRequirements: Record<string, number> };
  participants: { userId: string; username: string; guest: boolean; seatRole?: "player" | "spectator"; formerTeamId?: string; team?: Team }[];
  players: Player[]; playerSource?: string; playerPoolId?: string; currentPlayerId?: string; currentBid: number; currentBidder?: string; endsAt?: number;
  trades: { fromTeamId: string; toTeamId: string; offeredPlayerId: string; requestedPlayerId: string; acceptedBy: string[]; status: "pending" | "accepted" | "declined"; resolutionNote?: string }[];
  exportOptions: { impactPlayer: boolean; format: "round-robin" | "single-elimination" | "double-elimination" };
};
export type Identity = { id: string; username: string; guest: boolean };
export type FriendData = { friends: { id: string; username: string }[]; incoming: { id: string; username: string }[]; outgoing: { id: string; username: string }[] };
