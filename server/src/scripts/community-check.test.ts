import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import Database from 'better-sqlite3';
import {runMigrations} from '../lib/migrations/index.js';
import {provisionTenant} from '../lib/identity/tenant-provision.js';
import {deriveProviderCredentialKey,setTenantProviderCredential} from '../lib/providers/tenant-registry.js';

test('community readiness requires coverage of the stored provider key version',t=>{
  const directory=mkdtempSync(join(process.cwd(),'community-check-')),path=join(directory,'test.db');
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const database=new Database(path),tenantId=randomUUID(),root=randomUUID();
  runMigrations(database);
  provisionTenant(database,{tenantId,ownerUserId:randomUUID(),slug:'check',tenantName:'Test',ownerEmail:randomUUID(),ownerDisplayName:'Owner',passwordHash:randomUUID(),now:Date.now()});
  setTenantProviderCredential(database,{tenantId,provider:'openai',secret:randomUUID(),keyVersion:4,key:deriveProviderCredentialKey(root,4)});
  database.close();
  const before=readFileSync(path);
  const check=(previous:Record<number,string>)=>spawnSync(process.execPath,['--import','tsx',fileURLToPath(new URL('./community-check.ts',import.meta.url))],{
    encoding:'utf8',env:{PATH:process.env.PATH,NODE_ENV:'test',JWT_SECRET:randomUUID(),DB_PATH:path,COMMUNITY_TENANT_SLUG:'check',
      SMTP_HOST:randomUUID(),SMTP_FROM:randomUUID(),PROVIDER_CREDENTIAL_PREVIOUS_KEYS:JSON.stringify(previous)}
  });
  const held=check({4:root});
  assert.equal(held.status,0,held.stderr);
  assert.equal(JSON.parse(held.stdout).configuredApiProviders,1);
  const missing=check({});
  assert.equal(missing.status,2);
  assert.match(missing.stderr,/key version 4/);
  assert.equal(JSON.parse(missing.stdout).configuredApiProviders,0);
  assert.deepEqual(readFileSync(path),before);
});
