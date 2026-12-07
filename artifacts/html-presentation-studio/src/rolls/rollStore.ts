// What this browser remembers about rolls. Nothing here is a cookie: it never travels with a request.

/** sessionStorage key (this tab only) of the roll just created here, with its shown-once admin token. */
export const CREATED_ROLL_KEY = 'ab-created-roll';

// The seats this browser took at a roll, so the roll page can mark them "You". localStorage, so the mark is still
// there when the link is opened again in another tab. It is a label only: the API does not know or care.
const seatsKey = (rollId: string) => `ab-roll-seats:${rollId}`;

export function readSeats(rollId: string): number[] {
  try {
    const seats: unknown = JSON.parse(window.localStorage.getItem(seatsKey(rollId)) ?? '[]');
    return Array.isArray(seats) ? seats.filter((seat): seat is number => Number.isInteger(seat)) : [];
  } catch {
    return [];
  }
}

export function rememberSeat(rollId: string, seat: number) {
  const seats = readSeats(rollId);
  if (seats.includes(seat)) return seats;
  const next = [...seats, seat];
  try {
    window.localStorage.setItem(seatsKey(rollId), JSON.stringify(next));
  } catch { /* storage unavailable: the seat is still marked until the page is left */ }
  return next;
}
