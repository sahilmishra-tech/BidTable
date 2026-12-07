import { describe, expect, it } from "vitest";
import { fingerprintPlayers, importPlayers } from "./csv.js";

describe("player CSV import", () => {
  it("accepts the documented columns and quoted names", () => {
    const result = importPlayers('name,role,status,basePrice,capStatus\n"Pat, Jr.",All-rounder,Indian,50,Uncapped');
    expect(result.errors).toEqual([]);
    expect(result.players).toMatchObject([{ name: "Pat, Jr.", role: "All-rounder", capStatus: "Uncapped", status: "Indian", basePrice: 50 }]);
  });

  it("reports invalid source row numbers and does not include invalid players", () => {
    const result = importPlayers("name,role,status,basePrice\nOkay,Batter,Indian,20\n\n,Bowler,Other,10.5");
    expect(result.players).toHaveLength(1);
    expect(result.errors).toEqual(expect.arrayContaining([
      "Row 4: name is required.",
      "Row 4: status must be Indian or Overseas.",
      "Row 4: basePrice must be a whole number of lakhs."
    ]));
  });

  it("keeps CSVs without capStatus importable as unclassified", () => {
    const result = importPlayers("name,role,status,basePrice\nLegacy Player,Batter,Indian,50");
    expect(result.errors).toEqual([]);
    expect(result.players[0].capStatus).toBe("Unclassified");
  });

  it("fingerprints the same player pool independently of generated ids and row order", () => {
    const first = importPlayers("name,role,status,basePrice,capStatus\nPlayer A,Batter,Indian,50,Capped\nPlayer B,Bowler,Overseas,80,Uncapped").players;
    const second = importPlayers("capStatus,basePrice,status,name,role\nUncapped,80,Overseas,Player B,Bowler\nCapped,50,Indian,Player A,Batter").players;
    expect(first[0].id).not.toBe(second[0].id);
    expect(fingerprintPlayers(first)).toBe(fingerprintPlayers(second));
    expect(fingerprintPlayers(first)).not.toBe(fingerprintPlayers(first.map((player) => ({ ...player, capStatus: "Uncapped" }))));
  });
});
