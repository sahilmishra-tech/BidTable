import type { Room } from "./types";

type BidDisplayState = Pick<Room, "currentBid" | "currentBidder"> & { settings: Pick<Room["settings"], "bidTiers"> };

export function nextBid(room: BidDisplayState): number {
  if (!room.currentBidder) return room.currentBid;
  const tier = room.settings.bidTiers.find((item) => item.below === null || room.currentBid < item.below);
  return room.currentBid + (tier?.increment ?? 20);
}
