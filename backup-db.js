/**
 * Nightly copy of the Crown database. Run by the crown-backup timer that harden-apply.sh installs:
 *   node backup-db.js
 * Uses SQLite's own online backup, so it is safe while the server is running.
 * Keeps the newest BACKUP_KEEP copies (default 14) in BACKUP_DIR (default /var/backups/crown).
 */
const fs = require("fs"), path = require("path");
const Database = require("better-sqlite3");
const SRC  = process.env.CROWN_DB   || "/var/lib/crown/crown.db";
const DIR  = process.env.BACKUP_DIR || "/var/backups/crown";
const KEEP = parseInt(process.env.BACKUP_KEEP || "14", 10);
(async () => {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const dest = path.join(DIR, "crown-" + new Date().toISOString().slice(0, 10) + ".db");
  const db = new Database(SRC, { readonly: true, fileMustExist: true });
  await db.backup(dest);
  db.close();
  fs.chmodSync(dest, 0o600);
  const old = fs.readdirSync(DIR).filter(f => /^crown-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(KEEP);
  for (const f of old) fs.unlinkSync(path.join(DIR, f));
  console.log("backup written: " + dest + " (" + Math.round(fs.statSync(dest).size / 1024) + " KB), kept " + Math.min(KEEP, old.length + KEEP) + " at most");
})().catch(e => { console.error("backup failed: " + e.message); process.exit(1); });
