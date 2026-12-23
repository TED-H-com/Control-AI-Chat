import {createHash} from 'node:crypto';
import type {Migration} from './index.js';

const sql=`
CREATE TABLE community_registrations(
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  locale TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  network_digest TEXT NOT NULL,
  decision TEXT CHECK(decision IN ('approve','reject')),
  reviewer_id TEXT,
  reviewed_at INTEGER,
  CHECK((decision IS NULL AND reviewer_id IS NULL AND reviewed_at IS NULL)
    OR (decision IS NOT NULL AND reviewer_id IS NOT NULL AND reviewed_at IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX community_pending ON community_registrations(tenant_id,email) WHERE decision IS NULL;
CREATE INDEX community_network ON community_registrations(network_digest,requested_at);
CREATE INDEX community_inbox ON community_registrations(tenant_id,requested_at);

CREATE INDEX registration_cooldown ON community_registrations(tenant_id,email,reviewed_at);
CREATE INDEX registration_cleanup ON community_registrations(coalesce(reviewed_at,requested_at));
CREATE TABLE registration_limits(
  network_digest TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX registration_expiry ON registration_limits(expires_at);
`;

export const migration007:Migration={
  version:7,name:'registration_admission',checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
