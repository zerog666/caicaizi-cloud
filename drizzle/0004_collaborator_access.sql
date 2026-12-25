ALTER TABLE nodes ADD COLUMN collab_access text;
--> statement-breakpoint
CREATE TABLE collab_settings (
  id integer PRIMARY KEY,
  global_access text NOT NULL DEFAULT 'write'
);
