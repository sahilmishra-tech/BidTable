import type { Room } from "./types";

type BidDisplayState = Pick<Room, "currentBid" | "currentBidder"> & { settings: Pick<Room["settings"], "bidTiers"> };

export type AuctionSet = "Batting" | "All-rounders" | "Bowling" | "Other";

export function auctionSetForRole(role: string): AuctionSet {
  const normalizedRole = role.toLowerCase().replace(/[^a-z]/g, "");
  if (normalizedRole.includes("allround") || normalizedRole === "ar") return "All-rounders";
  if (normalizedRole.includes("bowl") || normalizedRole.includes("spin") || normalizedRole.includes("pace")) return "Bowling";
  if (normalizedRole.includes("batt") || normalizedRole.includes("wicket") || normalizedRole.includes("keeper")) return "Batting";
  return "Other";
}

export function nextBid(room: BidDisplayState): number {
  if (!room.currentBidder) return room.currentBid;
  const tier = room.settings.bidTiers.find((item) => item.below === null || room.currentBid < item.below);
  return room.currentBid + (tier?.increment ?? 20);
}
