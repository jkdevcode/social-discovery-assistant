-- @sqlite-requires-foreign-keys-off

CREATE TABLE profiles_new (
  profile_id TEXT PRIMARY KEY NOT NULL,
  current_status TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (
      current_status IN (
        'unreviewed',
        'accepted',
        'dismissed',
        'contacted',
        'do-not-contact'
      )
    ),
  first_seen_at TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  CHECK (first_seen_at <= last_event_at)
) STRICT;

CREATE TABLE profile_identities_new (
  profile_id TEXT NOT NULL REFERENCES profiles_new (profile_id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (length(trim(platform)) > 0),
  identity_kind TEXT NOT NULL CHECK (identity_kind IN ('external-id', 'canonical-url')),
  identifier TEXT NOT NULL CHECK (length(trim(identifier)) > 0),
  is_primary INTEGER NOT NULL DEFAULT 1 CHECK (is_primary IN (0, 1)),
  UNIQUE (platform, identity_kind, identifier),
  UNIQUE (profile_id, identity_kind, identifier)
) STRICT;

CREATE TABLE profile_aliases_new (
  alias_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles_new (profile_id) ON DELETE CASCADE,
  alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
  source TEXT NOT NULL CHECK (length(trim(source)) > 0),
  created_at TEXT NOT NULL,
  UNIQUE (profile_id, alias)
) STRICT;

CREATE TABLE profile_events_new (
  event_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles_new (profile_id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(trim(idempotency_key)) > 0),
  event_type TEXT NOT NULL CHECK (length(trim(event_type)) > 0),
  occurred_at TEXT NOT NULL,
  status_after TEXT
    CHECK (
      status_after IS NULL OR
      status_after IN (
        'unreviewed',
        'accepted',
        'dismissed',
        'contacted',
        'do-not-contact'
      )
    ),
  event_schema_version INTEGER NOT NULL CHECK (event_schema_version IN (0, 1)),
  payload_json TEXT,
  CHECK (
    (event_schema_version = 0 AND payload_json IS NULL) OR
    (event_schema_version = 1 AND payload_json IS NOT NULL)
  )
) STRICT;

INSERT INTO profiles_new (
  profile_id,
  current_status,
  first_seen_at,
  last_event_at
)
SELECT
  profile_id,
  current_status,
  first_seen_at,
  last_event_at
FROM profiles;

INSERT INTO profile_identities_new (
  profile_id,
  platform,
  identity_kind,
  identifier,
  is_primary
)
SELECT
  profile_id,
  platform,
  identity_kind,
  identifier,
  is_primary
FROM profile_identities;

INSERT INTO profile_aliases_new (
  alias_id,
  profile_id,
  alias,
  source,
  created_at
)
SELECT
  alias_id,
  profile_id,
  alias,
  source,
  created_at
FROM profile_aliases;

INSERT INTO profile_events_new (
  event_id,
  profile_id,
  idempotency_key,
  event_type,
  occurred_at,
  status_after,
  event_schema_version,
  payload_json
)
SELECT
  event_id,
  profile_id,
  idempotency_key,
  event_type,
  occurred_at,
  status_after,
  0,
  NULL
FROM profile_events;

DROP TABLE profile_events;
DROP TABLE profile_aliases;
DROP TABLE profile_identities;
DROP TABLE profiles;

ALTER TABLE profiles_new RENAME TO profiles;
ALTER TABLE profile_identities_new RENAME TO profile_identities;
ALTER TABLE profile_aliases_new RENAME TO profile_aliases;
ALTER TABLE profile_events_new RENAME TO profile_events;

CREATE UNIQUE INDEX profile_identities_one_primary
  ON profile_identities (profile_id)
  WHERE is_primary = 1;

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
