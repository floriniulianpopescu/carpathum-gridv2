-- 0010: API tenancy and access (SPEC §9): orgs, API keys, watchlists, event feed.

CREATE TABLE orgs (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO orgs (id, name) VALUES ('org_demo', 'Carpathum demo');

-- Key format: cg_<env>_<key id>_<secret>. Only an argon2id hash of the secret is stored.
CREATE TABLE api_keys (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9a-z]{12}$'),
  org_id      text NOT NULL REFERENCES orgs(id),
  env         text NOT NULL CHECK (env IN ('live','test')),
  name        text NOT NULL,
  secret_hash text NOT NULL,
  scopes      text[] NOT NULL,
  roles       text[] NOT NULL DEFAULT '{analyst}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

CREATE TABLE watchlists (
  id         text PRIMARY KEY CHECK (id ~ '^wl_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES orgs(id),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE TABLE watchlist_vessels (
  watchlist_id text NOT NULL REFERENCES watchlists(id),
  vessel_id    text NOT NULL REFERENCES vessels(id),
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (watchlist_id, vessel_id)
);

-- Outbox / event feed (Q24). Delivery (webhooks, FCM) reads from here.
CREATE TABLE events (
  id         text PRIMARY KEY CHECK (id ~ '^evt_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES orgs(id),
  type       text NOT NULL CHECK (type IN ('assessment.completed','watch.status_changed','vessel.sanctions_listed','interference.zone_changed')),
  data       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_org_id ON events (org_id, id);
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE usage_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        text NOT NULL REFERENCES orgs(id),
  actor         text NOT NULL,
  kind          text NOT NULL,
  assessment_id text REFERENCES assessments(id),
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER usage_events_append_only BEFORE UPDATE OR DELETE ON usage_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

ALTER TABLE assessments ADD CONSTRAINT assessments_org_fk FOREIGN KEY (org_id) REFERENCES orgs(id);
