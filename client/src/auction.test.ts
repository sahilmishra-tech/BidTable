import { describe, expect, it } from "vitest";
import { auctionSetForRole, nextBid } from "./auction";
import type { Room } from "./types";

const auctionAt = (currentBid: number, currentBidder?: string): Pick<Room, "currentBid" | "currentBidder"> & { settings: Pick<Room["settings"], "bidTiers"> } => ({
  currentBid,
  currentBidder,
  settings: {
    bidTiers: [
      { below: 100, increment: 5 },
      { below: 200, increment: 10 },
      { below: 500, increment: 20 },
      { below: null, increment: 25 }
    ]
  }
});

describe("client bid display", () => {
  it("uses the base price for the opening bid", () => {
    expect(nextBid(auctionAt(50))).toBe(50);
  });

  it("shows the next tier increment at each threshold", () => {
    expect(nextBid(auctionAt(99, "team"))).toBe(104);
    expect(nextBid(auctionAt(100, "team"))).toBe(110);
    expect(nextBid(auctionAt(200, "team"))).toBe(220);
    expect(nextBid(auctionAt(500, "team"))).toBe(525);
  });
});

describe("auction player sets", () => {
  it("groups batters and keepers, all-rounders, and bowlers separately", () => {
    expect(auctionSetForRole("Batter", "Capped")).toBe("Capped Batters");
    expect(auctionSetForRole("Wicketkeeper", "Capped")).toBe("Capped Wicketkeepers");
    expect(auctionSetForRole("WK-Batter", "Capped")).toBe("Capped Wicketkeepers");
    expect(auctionSetForRole("All-rounder", "Uncapped")).toBe("Uncapped All-rounders");
    expect(auctionSetForRole("Spinner", "Uncapped")).toBe("Uncapped Bowlers");
    expect(auctionSetForRole("Fast Bowler", "Capped")).toBe("Capped Bowlers");
  });
});
