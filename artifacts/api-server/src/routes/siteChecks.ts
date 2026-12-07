import { Router, type IRouter } from "express";
import { z } from "zod";
import { clientKey, ownOriginOnly, sendError, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";
import { CheckRefusal, runSiteCheck } from "../lib/siteCheck/runCheck";

// Agent-Readiness Checker: POST a public URL, get back a report on how well AI agents and crawlers can find, read
// and use it. Stateless (no table, works without a database). The server fetches an address a stranger supplies,
// so every outbound request goes through lib/siteCheck/safeFetch.ts; nothing in this file touches the network.

const router: IRouter = Router();

const CheckBody = z.object({ url: z.string().trim().min(1).max(2048) });

// A check holds a connection open for up to ~30 seconds and makes up to 20 outbound requests of up to 1.5 MB each
// (pages are reduced to facts as they arrive, so their HTML is not held). So on top of the rate limits each client
// may run only two at a time, and the instance as a whole only a few, which keeps the worst case to a known amount
// of memory and CPU.
const MAX_IN_FLIGHT_PER_CLIENT = 2;
const MAX_IN_FLIGHT = 8;
const inFlight = new Map<string, number>();
let inFlightTotal = 0;

router.use("/site-checks", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// ownOriginOnly: another website must not be able to run checks from its visitors' browsers and addresses.
router.post("/site-checks", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 10 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 30 }), async (req, res) => {
  const parsed = CheckBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const client = clientKey(req) ?? "unknown";
  const running = inFlight.get(client) ?? 0;
  if (running >= MAX_IN_FLIGHT_PER_CLIENT) {
    res.set("Retry-After", "20");
    return sendError(res, 429, "too_many_checks", "Two checks from this address are already running. Wait for one to finish.");
  }
  if (inFlightTotal >= MAX_IN_FLIGHT) {
    res.set("Retry-After", "20");
    return sendError(res, 503, "busy", "The checker is busy. Try again in a few seconds.");
  }

  inFlight.set(client, running + 1);
  inFlightTotal += 1;
  try {
    res.json(await runSiteCheck(parsed.data.url));
  } catch (err) {
    // A refusal carries a message written for the caller. Anything else goes to the app's error handler, which
    // logs it and answers with a generic 500: no stack trace, address or library message reaches the response.
    if (!(err instanceof CheckRefusal)) throw err;
    sendError(res, err.code === "invalid_url" ? 400 : 422, err.code, err.message);
  } finally {
    inFlightTotal -= 1;
    const left = (inFlight.get(client) ?? 1) - 1;
    if (left > 0) inFlight.set(client, left);
    else inFlight.delete(client);
  }
});

export default router;
