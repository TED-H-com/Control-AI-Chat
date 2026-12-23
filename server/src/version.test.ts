import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { APP_VERSION } from './version.js';

const dockerfile=readFileSync(new URL('../../Dockerfile',import.meta.url),'utf8');

test('application version matches VERSION and both package manifests',()=>{
  const read=(url:URL):{version:string}=>JSON.parse(readFileSync(url,'utf8')) as {version:string};
  for(const directory of ['../','../../web/']){
    assert.equal(read(new URL(`${directory}package.json`,import.meta.url)).version,APP_VERSION);
    const lock=JSON.parse(readFileSync(new URL(`${directory}package-lock.json`,import.meta.url),'utf8')) as {version:string;packages:Record<string,{version?:string}>};
    assert.equal(lock.version,APP_VERSION);
    assert.equal(lock.packages['']?.version,APP_VERSION);
  }
  assert.equal(readFileSync(new URL('../../VERSION',import.meta.url),'utf8').trim(),APP_VERSION);
  const escaped=APP_VERSION.replaceAll('.',String.raw`\.`);
  const compose=readFileSync(new URL('../../docker-compose.yml',import.meta.url),'utf8');
  assert.match(dockerfile,new RegExp(`ARG APP_VERSION=${escaped}`));
  assert.match(dockerfile,new RegExp(`ARG VCS_REF=v${escaped}`));
  assert.ok(compose.includes(`APP_VERSION: \${APP_VERSION:-${APP_VERSION}}`));
  assert.ok(compose.includes(`VCS_REF: \${VCS_REF:-v${APP_VERSION}}`));
});

test('the runtime image keeps /app root-owned and checks access as node',()=>{
  const runtime=dockerfile.replace(/\\\n\s*/g,'').split(/^FROM .* AS runtime$/m)[1];
  assert.ok(runtime,'missing runtime stage');
  const [root,node]=runtime.split(/^USER node$/m);
  assert.ok(root&&node,'missing USER node');
  const fix=String.raw`RUN find /app ! -type l \( ! -perm -go=r -o -type d ! -perm -go=x \) -exec chmod go+rX {} +`;
  assert.ok(root.indexOf('\n'+fix)>runtime.lastIndexOf('\nCOPY '),'fix modes after the last COPY and before USER node');
  const guard=node.split('\n').find(line=>line.startsWith('RUN problems=$(find /app '));
  assert.ok(guard,'missing access check after USER node');
  assert.ok(guard.includes(String.raw`find /app ! -type l \( ! -readable -o -type d ! -executable \) -print 2>&1`));
  assert.match(guard,/&& \[ -z "\$problems" \] \|\| .*exit 1/);
  assert.doesNotMatch(runtime,/\bchown\b(?! -R node:node \/data$)/m,'only /data should change ownership');
  assert.doesNotMatch(runtime,/chmod[^\n]*[+=][rxXst]*w|--chmod=\d*[2367]\b/,'nothing may become writable for others');
});
