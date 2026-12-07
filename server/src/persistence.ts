import type { RoomState } from "./domain.js";
import type { RoomDocument } from "./models.js";

export function parseRoom(document: RoomDocument): RoomState {
  const raw = document.toObject();
  return {
    ...raw,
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
