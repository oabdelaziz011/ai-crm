-- Short-lived encrypted refresh replay for first-party session rotation.
-- Stores only authenticated ciphertext. Never stores a successor refresh token in plaintext.
-- Replay window is enforced by the API and expires quickly.
-- Do not apply to Production until staging validation and explicit approval.
-- Rollback: drop index auth_sessions_replay_expires_idx, then drop the three columns.
-- Rollback loses in-flight recovery records only; hashed refresh sessions remain.

alter table app_runtime.auth_sessions
  add column if not exists successor_session_id text null,
  add column if not exists replay_ciphertext text null,
  add column if not exists replay_expires_at timestamptz null;

create index if not exists auth_sessions_replay_expires_idx
  on app_runtime.auth_sessions (replay_expires_at)
  where replay_ciphertext is not null;

comment on column app_runtime.auth_sessions.replay_ciphertext is
  'AES-256-GCM ciphertext of the successor refresh response. Cleared on logout, revocation, or expiry.';
