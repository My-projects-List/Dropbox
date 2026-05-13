const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const DB_PATH = process.env.DB_PATH || './data/storage.db';
const dbDir = path.dirname(DB_PATH);

// Ensure data directory exists
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ─────────────────────────────────────────────
// Schema
// ─────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    username    TEXT UNIQUE NOT NULL,
    email       TEXT UNIQUE NOT NULL,
    password    TEXT NOT NULL,
    storage_used    INTEGER DEFAULT 0,
    storage_limit   INTEGER DEFAULT 16106127360, -- 15 GB in bytes
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS folders (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    parent_id   TEXT,
    owner_id    TEXT NOT NULL,
    path        TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_id) REFERENCES folders(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS files (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    original_name TEXT NOT NULL,
    size          INTEGER NOT NULL,
    mime_type     TEXT,
    folder_id     TEXT,
    owner_id      TEXT NOT NULL,
    storage_path  TEXT NOT NULL,
    version       INTEGER DEFAULT 1,
    is_deleted    INTEGER DEFAULT 0,
    created_at    TEXT DEFAULT (datetime('now')),
    updated_at    TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (owner_id)  REFERENCES users(id)   ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS file_versions (
    id           TEXT PRIMARY KEY,
    file_id      TEXT NOT NULL,
    version      INTEGER NOT NULL,
    storage_path TEXT NOT NULL,
    size         INTEGER NOT NULL,
    created_by   TEXT NOT NULL,
    created_at   TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (file_id)    REFERENCES files(id)  ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id)  ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS shares (
    id             TEXT PRIMARY KEY,
    item_id        TEXT NOT NULL,
    item_type      TEXT NOT NULL CHECK(item_type IN ('file','folder')),
    owner_id       TEXT NOT NULL,
    shared_with_id TEXT,
    share_token    TEXT UNIQUE,
    permission     TEXT NOT NULL DEFAULT 'view' CHECK(permission IN ('view','edit')),
    is_public      INTEGER DEFAULT 0,
    expires_at     TEXT,
    created_at     TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (owner_id)       REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (shared_with_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    token      TEXT UNIQUE NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- Indexes for performance
  CREATE INDEX IF NOT EXISTS idx_files_owner    ON files(owner_id);
  CREATE INDEX IF NOT EXISTS idx_files_folder   ON files(folder_id);
  CREATE INDEX IF NOT EXISTS idx_files_name     ON files(name);
  CREATE INDEX IF NOT EXISTS idx_folders_owner  ON folders(owner_id);
  CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);
  CREATE INDEX IF NOT EXISTS idx_shares_item    ON shares(item_id, item_type);
  CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);
  CREATE INDEX IF NOT EXISTS idx_sessions_user  ON sessions(user_id);
`);

module.exports = db;
