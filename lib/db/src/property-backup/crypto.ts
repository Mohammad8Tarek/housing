/**
 * Passphrase encryption for property backup files (تشفير ملف النسخة).
 *
 * A backup holds password hashes, personal data and every record of a
 * property, so the file that leaves the server can be locked with a
 * passphrase the admin chooses. The layout is:
 *
 *   magic    8 bytes  "SHPBENC" + 0x01
 *   kdf      3 bytes  scrypt log2(N), r, p
 *   salt    16 bytes
 *   iv      12 bytes
 *   check   16 bytes  HMAC-SHA256(checkKey, "passphrase-check") (first 16 bytes)
 *   data     n bytes  AES-256-GCM of the gzip NDJSON backup
 *   tag     16 bytes  GCM authentication tag
 *
 * The 55-byte header is the GCM additional data, so changing any of it is
 * detected too. scrypt turns the passphrase into 64 bytes: the first 32 are
 * the AES key, the last 32 only feed the "check" value, which lets a wrong
 * passphrase be reported at once instead of as a damaged file.
 *
 * GCM can only prove the data is untouched once the last byte is read.
 * readBackup() therefore checks every table's SHA-256 as it goes, and the
 * restore reads the whole file (verifyBackup) before touching the database
 * and again inside one transaction, so a changed file never gets committed.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type CipherGCM,
  type DecipherGCM,
} from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { Transform, type Readable } from "node:stream";
import { BackupFormatError } from "./format.js";

export const ENCRYPTED_MAGIC = Buffer.from("SHPBENC\u0001", "latin1");
const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
const SALT_LEN = 16;
const IV_LEN = 12;
const CHECK_LEN = 16;
const TAG_LEN = 16;
export const ENCRYPTED_HEADER_LEN = 8 + 3 + SALT_LEN + IV_LEN + CHECK_LEN;

/** scrypt cost: N = 2^17, r = 8, p = 1 (about 128 MB and a fraction of a second). */
const DEFAULT_KDF = { logN: 17, r: 8, p: 1 };
/** Highest cost a file may ask for, so a crafted header cannot exhaust memory. */
const MAX_LOG_N = 20;
const MAX_R = 16;
const MAX_P = 4;

export const MIN_PASSPHRASE_LENGTH = 10;

export type PassphraseProblem = "required" | "wrong";

export class BackupPassphraseError extends BackupFormatError {
  constructor(
    public readonly problem: PassphraseProblem,
    message: string,
  ) {
    super(message);
    this.name = "BackupPassphraseError";
  }
}

export function checkPassphraseStrength(passphrase: string): string | null {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return `The passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  }
  if (passphrase.length > 1024) return "The passphrase is too long.";
  return null;
}

interface Kdf {
  logN: number;
  r: number;
  p: number;
}

function deriveKeys(
  passphrase: string,
  salt: Buffer,
  kdf: Kdf,
): Promise<{ key: Buffer; check: Buffer }> {
  const N = 2 ** kdf.logN;
  const maxmem = 128 * N * kdf.r * kdf.p + 32 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    scryptCb(
      passphrase.normalize("NFC"),
      salt,
      64,
      { N, r: kdf.r, p: kdf.p, maxmem },
      (err, buf) => {
        if (err) return reject(err);
        const check = createHmac("sha256", buf.subarray(32))
          .update("passphrase-check")
          .digest()
          .subarray(0, CHECK_LEN);
        resolve({ key: Buffer.from(buf.subarray(0, 32)), check });
      },
    );
  });
}

/**
 * A Transform that writes the encrypted envelope: header first, then the
 * ciphertext of everything piped in, then the GCM tag.
 */
export async function createEncryptStream(
  passphrase: string,
  kdf: Kdf = DEFAULT_KDF,
): Promise<Transform> {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const { key, check } = await deriveKeys(passphrase, salt, kdf);
  const header = Buffer.concat([
    ENCRYPTED_MAGIC,
    Buffer.from([kdf.logN, kdf.r, kdf.p]),
    salt,
    iv,
    check,
  ]);
  const cipher: CipherGCM = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  let headerSent = false;
  const sendHeader = (t: Transform) => {
    if (!headerSent) {
      headerSent = true;
      t.push(header);
    }
  };
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      sendHeader(this);
      cb(null, cipher.update(chunk));
    },
    flush(cb) {
      sendHeader(this);
      this.push(cipher.final());
      this.push(cipher.getAuthTag());
      cb();
    },
  });
}

export type BackupFileKind = "encrypted" | "plain" | "unknown";

/** Looks at the first bytes of a file to tell an encrypted backup from a plain one. */
export async function detectBackupFile(file: string): Promise<BackupFileKind> {
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(ENCRYPTED_MAGIC.length);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (bytesRead === ENCRYPTED_MAGIC.length && buf.equals(ENCRYPTED_MAGIC)) {
      return "encrypted";
    }
    if (bytesRead >= 2 && buf.subarray(0, 2).equals(GZIP_MAGIC)) return "plain";
    return "unknown";
  } finally {
    await fh.close();
  }
}

/**
 * Opens a backup file and returns a stream of its gzip bytes, decrypting it
 * first when it is encrypted. Throws BackupPassphraseError when the file is
 * encrypted and the passphrase is missing or wrong.
 */
export async function openBackupStream(
  file: string,
  passphrase?: string,
): Promise<{ stream: Readable; encrypted: boolean }> {
  const kind = await detectBackupFile(file);
  if (kind !== "encrypted") {
    // Plain files (CLI backups made without a passphrase) are read as before;
    // anything else fails later with "damaged or not gzip".
    return { stream: createReadStream(file), encrypted: false };
  }
  if (!passphrase) {
    throw new BackupPassphraseError(
      "required",
      "This backup file is encrypted: enter its passphrase.",
    );
  }
  const { size } = await stat(file);
  if (size < ENCRYPTED_HEADER_LEN + TAG_LEN) {
    throw new BackupFormatError(
      "Encrypted backup file is too short (file is truncated).",
    );
  }
  const fh = await open(file, "r");
  const header = Buffer.alloc(ENCRYPTED_HEADER_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  try {
    await fh.read(header, 0, header.length, 0);
    await fh.read(tag, 0, tag.length, size - TAG_LEN);
  } finally {
    await fh.close();
  }
  let o = ENCRYPTED_MAGIC.length;
  const kdf: Kdf = { logN: header[o]!, r: header[o + 1]!, p: header[o + 2]! };
  o += 3;
  if (
    kdf.logN < 10 ||
    kdf.logN > MAX_LOG_N ||
    kdf.r < 1 ||
    kdf.r > MAX_R ||
    kdf.p < 1 ||
    kdf.p > MAX_P
  ) {
    throw new BackupFormatError(
      "Encrypted backup header is invalid (file is damaged).",
    );
  }
  const salt = header.subarray(o, o + SALT_LEN);
  o += SALT_LEN;
  const iv = header.subarray(o, o + IV_LEN);
  o += IV_LEN;
  const check = header.subarray(o, o + CHECK_LEN);

  const keys = await deriveKeys(passphrase, salt, kdf);
  if (!timingSafeEqual(keys.check, check)) {
    throw new BackupPassphraseError(
      "wrong",
      "Wrong passphrase for this backup file.",
    );
  }
  const decipher: DecipherGCM = createDecipheriv("aes-256-gcm", keys.key, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);

  const input =
    size - TAG_LEN > ENCRYPTED_HEADER_LEN
      ? createReadStream(file, {
          start: ENCRYPTED_HEADER_LEN,
          end: size - TAG_LEN - 1,
        })
      : null;
  const out = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      cb(null, decipher.update(chunk));
    },
    flush(cb) {
      try {
        this.push(decipher.final());
        cb();
      } catch {
        cb(
          new BackupFormatError(
            "The encrypted backup file was changed or damaged (authentication failed).",
          ),
        );
      }
    },
  });
  if (input) {
    input.on("error", (e) => out.destroy(e));
    input.pipe(out);
  } else {
    out.end();
  }
  return { stream: out, encrypted: true };
}
