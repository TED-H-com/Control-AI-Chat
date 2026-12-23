import { createHash } from 'node:crypto';
import type { Migration } from './index.js';

const sql=`
CREATE TABLE gateway_windows(
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  upstream_id TEXT NOT NULL, window TEXT NOT NULL,
  used INTEGER NOT NULL CHECK(used>=0), tokens INTEGER NOT NULL CHECK(tokens>=0),
  cost_micros INTEGER NOT NULL CHECK(cost_micros>=0),
  PRIMARY KEY(tenant_id,upstream_id,window)
);
INSERT INTO gateway_windows SELECT tenant_id,upstream_id,'lifetime',used,0,0 FROM gateway_usage;
`;

export const migration005:Migration={
  version:5,name:'gateway_windows',
  checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
