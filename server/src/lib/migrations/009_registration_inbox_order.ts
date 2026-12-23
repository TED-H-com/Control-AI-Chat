import {createHash} from 'node:crypto';
import type {Migration} from './index.js';

const sql=`
DROP INDEX community_inbox;
CREATE INDEX registration_review_order ON community_registrations(tenant_id,requested_at,id)
  WHERE decision IS NOT 'reject';
`;

export const migration009:Migration={
  version:9,name:'registration_inbox_order',checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
