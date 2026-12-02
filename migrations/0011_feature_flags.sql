CREATE TABLE app_feature_flags (
  app_id TEXT NOT NULL,
  key TEXT NOT NULL,
  mode TEXT NOT NULL,
  segment_ids TEXT NOT NULL DEFAULT '[]',
  revision TEXT NOT NULL,
  PRIMARY KEY (app_id, key)
);
