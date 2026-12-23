import { createHash } from 'node:crypto';
import type { Migration } from './index.js';

const sql=`
CREATE TABLE gateway_keys(
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX gateway_owner ON gateway_keys(tenant_id,user_id,created_at);
`;

export const migration002:Migration={
  version:2,name:'gateway_keys',
  checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
