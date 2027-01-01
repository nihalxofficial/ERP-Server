import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { AuthenticatedRequest } from "./auth";

const WINDOW_MS = 15 * 60 * 1000;

function clientIpKey(req: Request): string {
  return ipKeyGenerator(req.ip || req.socket.remoteAddress || "unknown");
}

function limitMessage(message: string) {
  return { success: false, message };
}

// Separate limiter per authenticated user so multiple users behind the Next.js
// server IP do not share a single bucket.
export const userApiLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: 2000,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => {
    const userId = (req as AuthenticatedRequest).user?.id;
    return userId ? `user:${userId}` : `ip:${clientIpKey(req)}`;
  },
  message: limitMessage("Too many requests for this account, please try again later."),
});

// Protects requireAuth from invalid/missing token floods without counting
// valid authenticated traffic coming from the Next.js server IP.
export const authFailureLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  keyGenerator: (req) => `authfail:${clientIpKey(req)}`,
  message: limitMessage("Too many authentication attempts, please try again later."),
});

// Dedicated limiter for WooCommerce webhooks.
export const wooWebhookLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: 600,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `wh:woo:${clientIpKey(req)}`,
  message: limitMessage("Too many WooCommerce webhook requests."),
});

// Dedicated limiter for SteadFast webhooks.
export const steadfastWebhookLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: 600,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `wh:steadfast:${clientIpKey(req)}`,
  message: limitMessage("Too many SteadFast webhook requests."),
});

// Dedicated limiter for scheduled cron endpoints.
export const cronLimiter = rateLimit({
  windowMs: WINDOW_MS,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => `cron:${req.path}:${clientIpKey(req)}`,
  message: limitMessage("Too many cron requests."),
});
