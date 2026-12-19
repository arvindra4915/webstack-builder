-- RackStock Cloudflare D1 SQLite Schema
-- Apply remotely with:
--   npx wrangler d1 execute rackstock-db --remote --file=d1/schema.sql

CREATE TABLE IF NOT EXISTS d1_records (
  col TEXT NOT NULL,
  id TEXT NOT NULL,
  workspace_id TEXT NOT NULL DEFAULT '',
  owner_uid TEXT NOT NULL DEFAULT '',
  key_a TEXT NOT NULL DEFAULT '',
  key_b TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  rev INTEGER NOT NULL DEFAULT 1,
  ver INTEGER NOT NULL DEFAULT 1,
  deleted INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL,
  PRIMARY KEY (col, id)
);

CREATE INDEX IF NOT EXISTS idx_d1_ws_only_rev ON d1_records (workspace_id, rev);
CREATE INDEX IF NOT EXISTS idx_d1_ws_col_del ON d1_records (col, workspace_id, deleted);
CREATE INDEX IF NOT EXISTS idx_d1_ws_ka ON d1_records (col, workspace_id, key_a);
CREATE INDEX IF NOT EXISTS idx_d1_ws_kab ON d1_records (col, workspace_id, key_a, key_b);
CREATE INDEX IF NOT EXISTS idx_d1_status ON d1_records (col, status, active);

CREATE TABLE IF NOT EXISTS d1_org_revisions (
  workspace_id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  updated_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS d1_counters (
  counter_key TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  updated_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS d1_tx_assert (
  id INTEGER PRIMARY KEY,
  must_be_one INTEGER NOT NULL
);
