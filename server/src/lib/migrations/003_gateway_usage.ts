import { createHash } from 'node:crypto';
import type { Migration } from './index.js';

const sql=`
CREATE TABLE gateway_usage(
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  upstream_id TEXT NOT NULL,
  used INTEGER NOT NULL CHECK(used>=0),
  PRIMARY KEY(tenant_id,upstream_id)
);
`;

export const migration003:Migration={
  version:3,name:'gateway_usage',
  checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
