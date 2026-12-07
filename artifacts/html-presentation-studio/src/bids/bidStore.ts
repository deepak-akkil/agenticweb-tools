// What this browser remembers about biddings. Nothing here is a cookie: it never travels with a request.
import type { BidReceipt } from './api';

/** sessionStorage key (this tab only) of the bidding just created here, with its shown-once admin token. */
export const CREATED_BIDDING_KEY = 'ab-created-bidding';

// The receipts of the bids this browser placed in a bidding, so the bidding page can mark those seats "You", show
// each receipt again and check after the reveal that the bid is in the record as it was placed. localStorage, so
// they are still there when the link is opened again in another tab. A receipt of a held bid holds the bid itself
// (its value as text) and the salt: it stays in this browser.
const receiptsKey = (biddingId: string) => `ab-bidding-receipts:${biddingId}`;

const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';

/** A stored value as a receipt, or null when it is not one (storage can be edited, or hold an older shape). */
function asReceipt(value: unknown): BidReceipt | null {
  if (value === null || typeof value !== 'object') return null;
  const { seat, name, submittedAt, sealing, commitment, valueText, salt } = value as Record<string, unknown>;
  if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 1) return null;
  if (!isText(name) || !isText(submittedAt) || !isText(commitment)) return null;
  if (sealing !== 'held' && sealing !== 'timelock') return null;
  if (!isTextOrNull(valueText) || !isTextOrNull(salt)) return null;
  return { seat, name, submittedAt, sealing, commitment, valueText, salt };
}

export function readReceipts(biddingId: string): BidReceipt[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(receiptsKey(biddingId)) ?? '[]');
    return Array.isArray(stored) ? stored.flatMap(item => asReceipt(item) ?? []) : [];
  } catch {
    return [];
  }
}

export function rememberReceipt(biddingId: string, receipt: BidReceipt) {
  const receipts = readReceipts(biddingId);
  if (receipts.some(known => known.seat === receipt.seat)) return receipts;
  const next = [...receipts, receipt];
  try {
    window.localStorage.setItem(receiptsKey(biddingId), JSON.stringify(next));
  } catch { /* storage unavailable: the receipt is still shown until the page is left */ }
  return next;
}
