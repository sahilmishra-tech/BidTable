import { afterEach, describe, expect, it, vi } from "vitest";
import { getCorsOptions } from "./cors.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("CORS configuration", () => {
  it("reflects any requesting origin when wildcard mode is selected", () => {
    vi.stubEnv("ALLOWED_ORIGINS", "*");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(getCorsOptions()).toEqual({ origin: true, credentials: true });
  });

  it("keeps an explicit list of allowed origins", () => {
    vi.stubEnv("ALLOWED_ORIGINS", "https://auction.example, http://localhost:5173");
    expect(getCorsOptions()).toEqual({
      origin: ["https://auction.example", "http://localhost:5173"],
      credentials: true
    });
  });

  it("rejects mixing wildcard with individual origins", () => {
    vi.stubEnv("ALLOWED_ORIGINS", "*,https://auction.example");
    expect(() => getCorsOptions()).toThrow('ALLOWED_ORIGINS must be "*" by itself');
  });
});
