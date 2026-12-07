import type { RequestHandler } from "express";
import { clientKey } from "./public-api";

type Bucket = { count: number; resetAt: number };

// Fixed-window limiter kept in memory. With autoscale each instance counts on its own, so this is a
// best-effort brake on scripted abuse, not a guarantee.
export function rateLimit({ windowMs, max }: { windowMs: number; max: number }): RequestHandler {
  const buckets = new Map<string, Bucket>();

  return (req, res, next) => {
    const now = Date.now();
    if (buckets.size > 10_000) {
      for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    }

    const key = clientKey(req) ?? "unknown";
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    if (bucket.count > max) {
      res.set("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
      res.status(429).json({ error: "rate_limited", message: "Too many requests. Try again later." });
      return;
    }
    next();
  };
}
