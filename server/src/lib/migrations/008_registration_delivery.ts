import {createHash} from 'node:crypto';
import type {Migration} from './index.js';

const sql=`
ALTER TABLE community_registrations ADD COLUMN invited_user_id TEXT;
CREATE INDEX registration_user ON community_registrations(tenant_id,invited_user_id);
ALTER TABLE community_registrations ADD COLUMN activation_digest TEXT;
ALTER TABLE community_registrations ADD COLUMN delivery_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE community_registrations ADD COLUMN sent_at INTEGER;
CREATE UNIQUE INDEX community_activation ON community_registrations(activation_digest);
`;

export const migration008:Migration={
  version:8,name:'registration_delivery',checksumSha256:createHash('sha256').update(sql).digest('hex'),
  up(database){database.exec(sql)}
};
