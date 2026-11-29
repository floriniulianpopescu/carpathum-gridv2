-- 0012: signed reports (SPEC §8, Q13, Q14).

CREATE TABLE signing_keys (
  kid         text PRIMARY KEY,
  alg         text NOT NULL CHECK (alg = 'EdDSA'),
  public_x    text NOT NULL,              -- Ed25519 public key, base64url (JWK "x")
  created_at  timestamptz NOT NULL DEFAULT now(),
  not_after   timestamptz,
  revoked_at  timestamptz
);

CREATE TABLE reports (
  id             text PRIMARY KEY CHECK (id ~ '^rpt_[0-9A-HJKMNP-TV-Z]{26}$'),
  assessment_id  text NOT NULL REFERENCES assessments(id),
  org_id         text NOT NULL REFERENCES orgs(id),
  masked         boolean NOT NULL,
  demo           boolean NOT NULL,
  canonical_json text NOT NULL,           -- the exact signed bytes (RFC 8785)
  json_sha256    text NOT NULL,
  html_sha256    text NOT NULL,
  pdf_sha256     text NOT NULL,
  signature      text NOT NULL,           -- Ed25519 over "<json_sha256>.<pdf_sha256>", base64url
  key_id         text NOT NULL REFERENCES signing_keys(kid),
  renderer       jsonb NOT NULL,          -- chrome version + binary sha256, template version
  storage_path   text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assessment_id, org_id, masked)
);
CREATE INDEX reports_pdf_sha ON reports (pdf_sha256);
CREATE TRIGGER reports_append_only BEFORE UPDATE OR DELETE ON reports FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
