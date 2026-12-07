import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

export interface Identity {
  id: string;
  username: string;
  guest: boolean;
}

declare global {
  namespace Express {
    interface Request { identity?: Identity }
  }
}

export function signToken(identity: Identity): string {
  return jwt.sign(identity, process.env.JWT_SECRET!, { expiresIn: identity.guest ? "24h" : "7d" });
}

export function requireAuth(request: Request, response: Response, next: NextFunction): void {
  const token = request.headers.authorization?.replace(/^Bearer /i, "");
  if (!token) {
    response.status(401).json({ error: "Sign in or join as a guest to continue." });
    return;
  }
  try {
    request.identity = jwt.verify(token, process.env.JWT_SECRET!) as Identity;
    next();
  } catch {
    response.status(401).json({ error: "Your session expired. Sign in again." });
  }
}

export function requireAccount(request: Request, response: Response, next: NextFunction): void {
  if (!request.identity || request.identity.guest) {
    response.status(403).json({ error: "This feature requires a registered account." });
    return;
  }
  next();
}
