ALTER TABLE ad_placements ADD COLUMN match_rules TEXT NOT NULL DEFAULT '{}'
  CHECK (json_type(match_rules) = 'object');
