import type { Room } from "./types";

type BidDisplayState = Pick<Room, "currentBid" | "currentBidder"> & { settings: Pick<Room["settings"], "bidTiers"> };

export type AuctionCapStatus = "Capped" | "Uncapped" | "Unclassified";
export type AuctionSet = `${AuctionCapStatus} Batters` | `${AuctionCapStatus} Bowlers` | `${AuctionCapStatus} Wicketkeepers` | `${AuctionCapStatus} All-rounders` | `${AuctionCapStatus} Other`;

export function auctionSetForRole(role: string, capStatus: AuctionCapStatus = "Unclassified"): AuctionSet {
  const normalizedRole = role.toLowerCase().replace(/[^a-z]/g, "");
  const playerRole = normalizedRole.includes("allround") || normalizedRole === "ar" ? "All-rounders"
    : normalizedRole.includes("wicket") || normalizedRole.includes("keeper") || normalizedRole.startsWith("wk") ? "Wicketkeepers"
      : normalizedRole.includes("bowl") || normalizedRole.includes("spin") || normalizedRole.includes("pace") ? "Bowlers"
        : normalizedRole.includes("batt") ? "Batters" : "Other";
  return `${capStatus} ${playerRole}` as AuctionSet;
}

export function nextBid(room: BidDisplayState): number {
  if (!room.currentBidder) return room.currentBid;
  const tier = room.settings.bidTiers.find((item) => item.below === null || room.currentBid < item.below);
  return room.currentBid + (tier?.increment ?? 20);
}
