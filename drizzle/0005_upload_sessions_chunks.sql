CREATE TABLE upload_sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INTEGER,
  mime_type TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE upload_chunks (
  upload_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (upload_id, idx)
);
