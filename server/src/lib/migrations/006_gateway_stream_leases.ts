import { createHash } from 'node:crypto';
import type { Migration } from './index.js';

const sql=`
CREATE TABLE stream_leases(
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reservation_id TEXT NOT NULL,
  acquired_at INTEGER NOT NULL, heartbeat_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX stream_user ON stream_leases(tenant_id,user_id);
CREATE INDEX stream_expiry ON stream_leases(expires_at);
`;

export const migration006:Migration={
  version:6,name:'gateway_stream_leases',
  checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
