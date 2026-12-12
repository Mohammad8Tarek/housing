/**
 * Per-property backup and restore to a local file.
 * See docs/BACKUP-RESTORE.md ("Property backup to your machine").
 */
export {
  backupProperty,
  type BackupOptions,
  type BackupResult,
} from "./backup.js";
export {
  restoreProperty,
  RestoreError,
  type RestoreOptions,
  type RestoreResult,
  type UserRestoreSummary,
} from "./restore.js";
export {
  readBackup,
  verifyBackup,
  type ReadOptions,
  type VerifyResult,
} from "./reader.js";
export {
  BackupPassphraseError,
  MIN_PASSPHRASE_LENGTH,
  checkPassphraseStrength,
  createEncryptStream,
  detectBackupFile,
  openBackupStream,
  type BackupFileKind,
} from "./crypto.js";
export {
  BACKUP_FORMAT,
  FORMAT_VERSION,
  BackupFormatError,
  TableDigest,
  defaultBackupFileName,
  markers,
  parseHeader,
  type BackupHeader,
  type BackupTable,
} from "./format.js";
export {
  EXCLUDED_TABLES,
  SYSTEM_ROLES,
  USERS_KEY,
  type Queryable,
} from "./catalog.js";
export { connect } from "./connect.js";
