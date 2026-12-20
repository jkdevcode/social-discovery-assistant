CREATE TABLE profiles (
  profile_id TEXT PRIMARY KEY NOT NULL,
  current_status TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (current_status IN ('unreviewed', 'accepted', 'dismissed', 'contacted')),
  first_seen_at TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  CHECK (first_seen_at <= last_event_at)
) STRICT;

CREATE TABLE profile_identities (
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (length(trim(platform)) > 0),
  identity_kind TEXT NOT NULL CHECK (identity_kind IN ('external-id', 'canonical-url')),
  identifier TEXT NOT NULL CHECK (length(trim(identifier)) > 0),
  is_primary INTEGER NOT NULL DEFAULT 1 CHECK (is_primary IN (0, 1)),
  UNIQUE (platform, identity_kind, identifier),
  UNIQUE (profile_id, identity_kind, identifier)
) STRICT;

CREATE UNIQUE INDEX profile_identities_one_primary
  ON profile_identities (profile_id)
  WHERE is_primary = 1;

CREATE TABLE profile_aliases (
  alias_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE CASCADE,
  alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
  source TEXT NOT NULL CHECK (length(trim(source)) > 0),
  created_at TEXT NOT NULL,
  UNIQUE (profile_id, alias)
) STRICT;

CREATE TABLE profile_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(trim(idempotency_key)) > 0),
  event_type TEXT NOT NULL CHECK (length(trim(event_type)) > 0),
  occurred_at TEXT NOT NULL,
  status_after TEXT
    CHECK (
      status_after IS NULL OR
      status_after IN ('unreviewed', 'accepted', 'dismissed', 'contacted')
    )
) STRICT;

CREATE INDEX profile_events_by_profile_time
  ON profile_events (profile_id, occurred_at);

CREATE TRIGGER profile_events_are_append_only_update
  BEFORE UPDATE ON profile_events
  BEGIN
    SELECT RAISE(ABORT, 'profile_events is append-only');
  END;

CREATE TRIGGER profile_events_are_append_only_delete
  BEFORE DELETE ON profile_events
  BEGIN
    SELECT RAISE(ABORT, 'profile_events is append-only');
  END;
