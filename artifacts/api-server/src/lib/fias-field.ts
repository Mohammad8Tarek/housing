/**
 * Makes a value safe to put inside one field of a FIAS frame
 * (STX payload ETX, fields separated by "|").
 *
 * Frames are written with Buffer.from(payload, "ascii"), which keeps only
 * the low byte of each UTF-16 code unit. So any character whose low byte is
 * "|", a control byte (STX/ETX included) or DEL is dropped: a guest name
 * holding "|" would otherwise add fields to the command sent to the lock,
 * and one holding a control byte could end the frame early. Everything else
 * is kept exactly as it was sent before.
 */
export function fiasField(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const low = code & 0xff;
    if (low < 0x20 || low === 0x7c || low === 0x7f) continue;
    out += s[i];
  }
  return out;
}
