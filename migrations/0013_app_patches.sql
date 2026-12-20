ALTER TABLE app_versions ADD COLUMN baseline_id TEXT;
CREATE UNIQUE INDEX app_versions_baseline_id ON app_versions(app_id, baseline_id);

CREATE TABLE app_patches (
  app_id TEXT NOT NULL,
  baseline_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  commit_sha TEXT NOT NULL,
  sha256 TEXT,
  size INTEGER,
  status TEXT NOT NULL,
  release_type TEXT NOT NULL,
  mode TEXT NOT NULL,
  segment_ids TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, baseline_id, sequence),
  UNIQUE (app_id, baseline_id, commit_sha)
);
