import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("API connectivity errors", () => {
  it("explains how to fix an unreachable backend instead of showing Failed to fetch", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(request("/auth/guest", { method: "POST", body: "{}" }))
      .rejects.toThrow("Cannot reach the auction server");
  });
});
