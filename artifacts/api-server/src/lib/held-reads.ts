import type { Request, Response } from "express";
import { clientKey } from "./public-api";

// Held reads ("long polling") for the tools where an agent waits for something others do or for a moment in time: a
// roll's result, a bidding's reveal, a capsule's opening. `GET …?wait=N` holds the request until the item is final or
// the time is up, so an agent waits with one call instead of a polling loop.

/** The longest a read may be held, in seconds. */
export const MAX_WAIT_SECONDS = 30;

// A held read looks at its item once a second, which is cheap but not free. A client may hold a few at a time and
// this instance a bounded number, across all tools; a read beyond either limit is answered at once, as if it had
// sent no `wait`.
const MAX_HELD_PER_CLIENT = 6;
const MAX_HELD = 200;
const POLL_MS = 1000;
const heldBy = new Map<string, number>();
let heldTotal = 0;

/** Takes a place among the held reads; returns how to give it back, or null when there is none to take. */
function hold(client: string) {
  const mine = heldBy.get(client) ?? 0;
  if (mine >= MAX_HELD_PER_CLIENT || heldTotal >= MAX_HELD) return null;
  heldBy.set(client, mine + 1);
  heldTotal += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    heldTotal -= 1;
    const left = (heldBy.get(client) ?? 1) - 1;
    if (left > 0) heldBy.set(client, left);
    else heldBy.delete(client);
  };
}

/**
 * When an item changes next: at a known time (milliseconds), "any_moment" (whenever somebody else acts, so it is
 * looked at every second), or null (nothing more will happen by itself).
 */
export type NextChange = number | "any_moment" | null;

/**
 * Holds a read of `first` for up to `waitSeconds`, until `isFinal` says the item is final. Returns the item as it
 * stands when the hold ends, "gone" when it disappeared meanwhile (its creator cancelled it), or "hung_up" when the
 * caller closed the connection (there is nobody to answer).
 *
 * A timed change beyond the wait ends the hold at once: nothing would change before the time is up. One that is
 * already due (a beacon round running late) is retried once a second.
 */
export async function heldRead<T>(
  req: Request,
  res: Response,
  waitSeconds: number,
  first: T,
  item: { isFinal: (item: T) => boolean; nextChange: (item: T) => NextChange; reread: () => Promise<T | null> },
): Promise<T | "gone" | "hung_up"> {
  let current = first;
  if (waitSeconds <= 0 || item.isFinal(current)) return current;
  const release = hold(clientKey(req) ?? "unknown");
  if (!release) return current;
  const until = Date.now() + waitSeconds * 1000;
  // The response's close, not the request's: a request "closes" as soon as it has been read.
  let closed = false;
  res.on("close", () => { closed = true; });
  try {
    while (!closed && !item.isFinal(current)) {
      const now = Date.now();
      if (now >= until) break;
      const next = item.nextChange(current);
      if (next === null) break;
      let pause = POLL_MS;
      if (next !== "any_moment") {
        if (next > until) break;
        pause = Math.max(next - now + 250, POLL_MS);
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(pause, until - now)));
      if (closed) break;
      const latest = await item.reread();
      if (latest === null) return "gone";
      current = latest;
    }
  } finally {
    release();
  }
  return closed ? "hung_up" : current;
}
