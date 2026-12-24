-- @sqlite-requires-foreign-keys-off

ALTER TABLE profiles
  ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending-review'
    CHECK (review_status IN ('pending-review', 'approved', 'rejected', 'do-not-contact'));

ALTER TABLE profiles
  ADD COLUMN review_history_state TEXT NOT NULL DEFAULT 'projection-restored'
    CHECK (review_history_state IN ('complete', 'incomplete', 'projection-restored'));

ALTER TABLE profiles
  ADD COLUMN existence_status TEXT NOT NULL DEFAULT 'active'
    CHECK (existence_status IN ('active', 'archived'));

UPDATE profiles
SET review_status = CASE current_status
  WHEN 'accepted' THEN 'approved'
  WHEN 'contacted' THEN 'approved'
  WHEN 'dismissed' THEN 'rejected'
  WHEN 'do-not-contact' THEN 'do-not-contact'
  ELSE 'pending-review'
END;

-- Legacy status events do not contain enough information to become
-- ReviewDecision values. Keep their projection and expose the history gap.
UPDATE profiles
SET review_history_state = 'incomplete'
WHERE EXISTS (
  SELECT 1
  FROM profile_events AS event
  WHERE event.profile_id = profiles.profile_id
    AND (event.status_after IS NOT NULL OR event.event_type = 'review.decision-recorded')
);

CREATE TABLE profile_aliases_new (
  alias_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE CASCADE,
  alias_platform TEXT,
  alias_type TEXT,
  alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
  source TEXT NOT NULL CHECK (length(trim(source)) > 0),
  created_at TEXT NOT NULL,
  CHECK (
    (alias_platform IS NULL AND alias_type IS NULL)
    OR
    (
      alias_platform IS NOT NULL
      AND length(trim(alias_platform)) > 0
      AND alias_type IS NOT NULL
      AND alias_type IN ('username', 'legacy-username', 'other-identifier')
    )
  )
) STRICT;

-- Preserve historical values and IDs exactly. Their type/platform cannot be
-- derived faithfully from the old schema.
INSERT INTO profile_aliases_new (
  alias_id,
  profile_id,
  alias_platform,
  alias_type,
  alias,
  source,
  created_at
)
SELECT
  alias_id,
  profile_id,
  NULL,
  NULL,
  alias,
  source,
  created_at
FROM profile_aliases;

DROP TABLE profile_aliases;
ALTER TABLE profile_aliases_new RENAME TO profile_aliases;

CREATE UNIQUE INDEX profile_aliases_by_legacy_raw_value
  ON profile_aliases (profile_id, alias)
  WHERE alias_platform IS NULL AND alias_type IS NULL;

CREATE UNIQUE INDEX profile_aliases_by_typed_key
  ON profile_aliases (profile_id, alias_platform, alias_type, alias)
  WHERE alias_platform IS NOT NULL AND alias_type IS NOT NULL;

CREATE TRIGGER profile_aliases_require_typed_insert
  BEFORE INSERT ON profile_aliases
  WHEN NEW.alias_platform IS NULL
    OR NEW.alias_type IS NULL
    OR length(trim(NEW.alias_platform)) = 0
  BEGIN
    SELECT RAISE(ABORT, 'new profile aliases require platform and type');
  END;

CREATE TRIGGER profile_aliases_type_pair_update
  BEFORE UPDATE ON profile_aliases
  WHEN (NEW.alias_platform IS NULL) <> (NEW.alias_type IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'profile alias platform and type must be both known or unavailable');
  END;

CREATE TRIGGER profile_aliases_prevent_legacy_raw_collision_insert
  BEFORE INSERT ON profile_aliases
  WHEN EXISTS (
    SELECT 1
    FROM profile_aliases AS existing
    WHERE existing.profile_id = NEW.profile_id
      AND existing.alias = NEW.alias
      AND (NEW.alias_platform IS NULL OR existing.alias_platform IS NULL)
  )
  BEGIN
    SELECT RAISE(ABORT, 'typed profile alias collides with an unclassified legacy alias');
  END;

CREATE TRIGGER profile_aliases_prevent_legacy_raw_collision_update
  BEFORE UPDATE ON profile_aliases
  WHEN EXISTS (
    SELECT 1
    FROM profile_aliases AS existing
    WHERE existing.profile_id = NEW.profile_id
      AND existing.alias = NEW.alias
      AND existing.alias_id <> OLD.alias_id
      AND (NEW.alias_platform IS NULL OR existing.alias_platform IS NULL)
  )
  BEGIN
    SELECT RAISE(ABORT, 'profile alias collides with an unclassified legacy alias');
  END;

-- Historical profile_events have no per-event identity columns. Leave those
-- columns NULL rather than inferring an identity from a mutable profile row.
ALTER TABLE profile_events
  ADD COLUMN event_platform TEXT
    CHECK (event_platform IS NULL OR length(trim(event_platform)) > 0);

ALTER TABLE profile_events
  ADD COLUMN event_identity_kind TEXT
    CHECK (
      event_identity_kind IS NULL
      OR event_identity_kind IN ('external-id', 'canonical-url')
    );

ALTER TABLE profile_events
  ADD COLUMN event_identifier TEXT
    CHECK (event_identifier IS NULL OR length(trim(event_identifier)) > 0);

CREATE INDEX profile_events_by_event_identity
  ON profile_events (event_platform, event_identity_kind, event_identifier);

CREATE TRIGGER profile_events_require_identity_insert
  BEFORE INSERT ON profile_events
  WHEN NEW.event_platform IS NULL
    OR NEW.event_identity_kind IS NULL
    OR NEW.event_identifier IS NULL
  BEGIN
    SELECT RAISE(ABORT, 'new profile events require their envelope identity');
  END;

CREATE TABLE review_decisions (
  decision_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE RESTRICT,
  decision TEXT NOT NULL
    CHECK (decision IN ('pending-review', 'approved', 'rejected', 'do-not-contact')),
  reason_code TEXT NOT NULL
    CHECK (
      reason_code IN (
        'relevant',
        'not-relevant',
        'contact-not-desired',
        'reopen-for-review',
        'remove-do-not-contact',
        'other'
      )
    ),
  note TEXT,
  decided_by TEXT NOT NULL CHECK (length(trim(decided_by)) > 0),
  decided_at TEXT NOT NULL,
  provenance TEXT NOT NULL CHECK (provenance IN ('manual')),
  decision_order INTEGER NOT NULL CHECK (decision_order > 0),
  UNIQUE (profile_id, decision_order)
) STRICT;

CREATE TRIGGER review_decisions_are_append_only_update
  BEFORE UPDATE ON review_decisions
  BEGIN
    SELECT RAISE(ABORT, 'review_decisions is append-only');
  END;

CREATE TRIGGER review_decisions_are_append_only_delete
  BEFORE DELETE ON review_decisions
  BEGIN
    SELECT RAISE(ABORT, 'review_decisions is append-only');
  END;

CREATE TABLE contact_interactions (
  interaction_id TEXT PRIMARY KEY NOT NULL,
  profile_id TEXT NOT NULL REFERENCES profiles (profile_id) ON DELETE RESTRICT,
  interaction_type TEXT NOT NULL
    CHECK (interaction_type IN ('outbound-request', 'manual-connection')),
  current_status TEXT NOT NULL
    CHECK (
      current_status IN (
        'request-pending',
        'request-cancelled',
        'connection-established',
        'conversation-started'
      )
    ),
  initiated_by TEXT NOT NULL CHECK (length(trim(initiated_by)) > 0),
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (started_at <= updated_at)
) STRICT;

CREATE TABLE contact_interaction_history (
  interaction_id TEXT NOT NULL
    REFERENCES contact_interactions (interaction_id) ON DELETE RESTRICT,
  history_order INTEGER NOT NULL CHECK (history_order > 0),
  status TEXT NOT NULL
    CHECK (
      status IN (
        'request-pending',
        'request-cancelled',
        'connection-established',
        'conversation-started'
      )
    ),
  occurred_at TEXT NOT NULL,
  recorded_by TEXT NOT NULL CHECK (length(trim(recorded_by)) > 0),
  PRIMARY KEY (interaction_id, history_order)
) STRICT;

CREATE INDEX contact_interactions_by_profile
  ON contact_interactions (profile_id, started_at, interaction_id);

CREATE TRIGGER contact_interaction_history_is_append_only_update
  BEFORE UPDATE ON contact_interaction_history
  BEGIN
    SELECT RAISE(ABORT, 'contact interaction history is append-only');
  END;

CREATE TRIGGER contact_interaction_history_is_append_only_delete
  BEFORE DELETE ON contact_interaction_history
  BEGIN
    SELECT RAISE(ABORT, 'contact interaction history is append-only');
  END;
