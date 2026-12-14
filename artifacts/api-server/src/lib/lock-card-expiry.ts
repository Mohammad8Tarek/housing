// Expiry (FIAS "GD" departure date) written onto a door-lock card.
//
// A card used to default to 2099-12-31 when no checkout date was passed, so a
// lost card, or one never handed back, kept opening the room for good. Now:
//   - the stay's expected checkout date when it is known and not past,
//   - otherwise a bounded default (DEFAULT_CARD_VALIDITY_DAYS from today).
// FIAS sends the date as YYMMDD, so any calendar date is accepted by the
// Hotek bridge and by Onity's FIAS interface.

/** Validity of a card issued without a (usable) checkout date. */
export const DEFAULT_CARD_VALIDITY_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Departure date to encode. `checkOut` is any date string (ISO or
 * YYYY-MM-DD); an invalid or past one falls back to the bounded default. A
 * checkout dated today is kept (the card works until the checkout time).
 */
export function resolveCardDeparture(
  checkOut?: string | Date | null,
  now: Date = new Date(),
): Date {
  if (checkOut) {
    const d = checkOut instanceof Date ? checkOut : new Date(checkOut);
    if (!Number.isNaN(d.getTime()) && d.getTime() >= now.getTime() - DAY_MS) {
      return d;
    }
  }
  return new Date(now.getTime() + DEFAULT_CARD_VALIDITY_DAYS * DAY_MS);
}
