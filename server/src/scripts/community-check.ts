// Inspect the deployed database without migrating it, sending mail, or calling a provider.
import Database from 'better-sqlite3';
import {config} from '../config.js';
import {assertStoredKeyCoverage,heldProviderCredentialVersions} from '../lib/crypto/key-coverage.js';
import {APPLICATION_TTL_MS,registrationTarget} from '../app/identity/registration.js';

const db=new Database(config.dbPath,{readonly:true,fileMustExist:true});
try{
  const report=db.transaction(()=>{
    try{assertStoredKeyCoverage(db,config)}
    catch(error){console.error(error instanceof Error?error.message:String(error));process.exitCode=2}
    const held=heldProviderCredentialVersions(config.providerCredentialPreviousKeys,config.providerCredentialKeyVersion);
    const tenant=registrationTarget(db);
    const reviewers=db.prepare(`SELECT count(DISTINCT u.id) FROM users u
      JOIN user_roles ur ON ur.tenant_id=u.tenant_id AND ur.user_id=u.id
      JOIN roles r ON r.tenant_id=u.tenant_id AND r.id=ur.role_id
      WHERE u.tenant_id=? AND u.status='active' AND u.deleted_at IS NULL AND r.key IN ('owner','admin')`).pluck().get(tenant);
    const pending=db.prepare('SELECT count(*) FROM community_registrations WHERE tenant_id=? AND decision IS NULL AND requested_at>?').pluck().get(tenant,Date.now()-APPLICATION_TTL_MS);
    const models=db.prepare<[string|null],{provider_key:string;stored:number;key_version:number|null}>(`SELECT DISTINCT p.provider_key,p.key_version,
        p.credential_source='encrypted' AND p.credential_ciphertext IS NOT NULL AND p.key_version IS NOT NULL AS stored
      FROM groups g JOIN group_provider_access a ON a.group_id=g.id AND a.enabled=1
      JOIN provider_config p ON p.id=a.provider_config_id AND p.tenant_id=g.tenant_id AND p.enabled=1
      JOIN group_model_access ma ON ma.group_id=g.id AND ma.enabled=1
      JOIN model_catalog m ON m.id=ma.model_catalog_id AND m.tenant_id=g.tenant_id AND m.provider_key=p.provider_key AND m.enabled=1
      WHERE g.tenant_id=? AND g.is_system=1 AND g.deleted_at IS NULL`).all(tenant);
    const configuredApiProviders=models.filter(row=>row.stored&&row.key_version!==null&&held.has(row.key_version)).length;
    return {enabled:!!tenant,reviewers,pending,mailConfigured:!!config.smtp,configuredApiProviders};
  })();
  console.log(JSON.stringify(report));
  if(!report.enabled||!report.reviewers||!report.mailConfigured||!report.configuredApiProviders)process.exitCode=2;
}finally{db.close()}
