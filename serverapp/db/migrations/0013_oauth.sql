-- 0013: users and the built-in OAuth 2.1 + PKCE issuer (SPEC §9, D5, A6).

CREATE TABLE users (
  id            text PRIMARY KEY CHECK (id ~ '^usr_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id        text NOT NULL REFERENCES orgs(id),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  name          text NOT NULL,
  password_hash text NOT NULL,             -- argon2id
  roles         text[] NOT NULL DEFAULT '{analyst}',
  extra_scopes  text[] NOT NULL DEFAULT '{}', -- e.g. mask_unlisted for demo-laptop accounts
  created_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz
);

-- A validated authorization request awaiting the login form (no cookies needed).
CREATE TABLE oauth_requests (
  id             text PRIMARY KEY,
  client_id      text NOT NULL,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  state          text NOT NULL,
  scope          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE TABLE oauth_codes (
  code_hash      text PRIMARY KEY,         -- sha256 of the code; the code itself is never stored
  client_id      text NOT NULL,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  user_id        text NOT NULL REFERENCES users(id),
  scope          text NOT NULL,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE TABLE refresh_tokens (
  id          text PRIMARY KEY,
  token_hash  text NOT NULL UNIQUE,
  family_id   text NOT NULL,               -- rotation family: reuse of a used token revokes the family
  user_id     text NOT NULL REFERENCES users(id),
  client_id   text NOT NULL,
  scope       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX refresh_tokens_family ON refresh_tokens (family_id);
