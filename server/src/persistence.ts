import { DEFAULT_AUCTION_ROLE_ORDER, type RoomState } from "./domain.js";
import type { RoomDocument } from "./models.js";

export function parseRoom(document: RoomDocument): RoomState {
  const raw = document.toObject();
  const normalizePlayer = (player: RoomState["players"][number]) => ({ ...player, capStatus: player.capStatus ?? "Unclassified" as const });
  return {
    ...raw,
    settings: {
      ...raw.settings,
      auctionSetSize: raw.settings.auctionSetSize ?? 20,
      auctionRoleOrder: raw.settings.auctionRoleOrder ?? DEFAULT_AUCTION_ROLE_ORDER
    },
    players: raw.players.map(normalizePlayer),
    participants: raw.participants.map((participant) => participant.team
      ? { ...participant, team: { ...participant.team, squad: participant.team.squad.map(normalizePlayer) } }
      : participant),
    id: String(document._id),
    updatedAt: document.updatedAt?.getTime() ?? Date.now()
  };
}

export async function storeRoom(document: RoomDocument, state: RoomState): Promise<RoomState> {
  const { id: _id, updatedAt: _updatedAt, ...fields } = state;
  document.set(fields);
  await document.save();
  return parseRoom(document);
}
