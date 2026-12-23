import { createHash } from 'node:crypto';
import type { Migration } from './index.js';

const sql=`
CREATE TABLE gateway_settings(
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, policy TEXT NOT NULL CHECK(json_valid(policy)),
  author TEXT NOT NULL, updated_at INTEGER NOT NULL
);
`;

export const migration004:Migration={
  version:4,name:'gateway_settings',
  checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
