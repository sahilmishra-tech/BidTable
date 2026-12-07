import { createHash, randomUUID } from "node:crypto";
import type { Player, PlayerCapStatus, PlayerStatus } from "./domain.js";

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) {
      cells.push(value.trim());
      value = "";
    } else value += character;
  }
  if (quoted) throw new Error("Unclosed quoted CSV field.");
  cells.push(value.trim());
  return cells;
}

export function importPlayers(csv: string): { players: Player[]; errors: string[] } {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim());
  if (headerIndex < 0) return { players: [], errors: ["CSV is empty."] };
  let headers: string[];
  try { headers = splitRow(lines[headerIndex]).map((header) => header.toLowerCase()); }
  catch { return { players: [], errors: ["Header row contains an unclosed quoted field."] }; }
  const required = ["name", "role", "status", "baseprice"];
  const missing = required.filter((header) => !headers.includes(header));
  if (missing.length) return { players: [], errors: [`Missing required columns: ${missing.join(", ")}.`] };
  const players: Player[] = [];
  const errors: string[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    let columns: string[];
    try { columns = splitRow(line); }
    catch {
      errors.push(`Row ${index + 1}: contains an unclosed quoted field.`);
      continue;
    }
    const row = Object.fromEntries(headers.map((header, i) => [header, columns[i] ?? ""]));
    const rowNumber = index + 1;
    if (columns.length !== headers.length) errors.push(`Row ${rowNumber}: expected ${headers.length} columns, found ${columns.length}.`);
    const status = row.status.toLowerCase();
    const capStatus = row.capstatus ? row.capstatus.toLowerCase() : "unclassified";
    const price = Number(row.baseprice);
    if (!row.name) errors.push(`Row ${rowNumber}: name is required.`);
    if (!row.role) errors.push(`Row ${rowNumber}: role is required.`);
    if (!["indian", "overseas"].includes(status)) errors.push(`Row ${rowNumber}: status must be Indian or Overseas.`);
    if (!["capped", "uncapped", "unclassified"].includes(capStatus)) errors.push(`Row ${rowNumber}: capStatus must be Capped or Uncapped.`);
    if (!Number.isSafeInteger(price) || price < 0) errors.push(`Row ${rowNumber}: basePrice must be a whole number of lakhs.`);
    if (row.name && row.role && ["indian", "overseas"].includes(status) && ["capped", "uncapped", "unclassified"].includes(capStatus) && Number.isSafeInteger(price) && price >= 0 && columns.length === headers.length) {
      const normalizedCapStatus = capStatus === "capped" ? "Capped" : capStatus === "uncapped" ? "Uncapped" : "Unclassified";
      players.push({ id: randomUUID(), name: row.name, role: row.role, capStatus: normalizedCapStatus as PlayerCapStatus, status: (status === "indian" ? "Indian" : "Overseas") as PlayerStatus, basePrice: price, state: "available" });
    }
  }
  if (!lines.slice(headerIndex + 1).some((line) => line.trim())) errors.push("CSV must contain at least one player row.");
  return { players, errors };
}

export function fingerprintPlayers(players: Pick<Player, "name" | "role" | "capStatus" | "status" | "basePrice">[]): string {
  const canonicalPlayers = players.map((player) => ({
    name: player.name.trim().toLowerCase(),
    role: player.role.trim().toLowerCase(),
    capStatus: player.capStatus ?? "Unclassified",
    status: player.status,
    basePrice: player.basePrice
  })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return createHash("sha256").update(JSON.stringify(canonicalPlayers)).digest("hex");
}
