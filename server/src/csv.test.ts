import { describe, expect, it } from "vitest";
import { importPlayers } from "./csv.js";

describe("player CSV import", () => {
  it("accepts the documented columns and quoted names", () => {
    const result = importPlayers('name,role,status,basePrice\n"Pat, Jr.",All-rounder,Indian,50');
    expect(result.errors).toEqual([]);
    expect(result.players).toMatchObject([{ name: "Pat, Jr.", role: "All-rounder", status: "Indian", basePrice: 50 }]);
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
});
