import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';

function paths(overrides:NodeJS.ProcessEnv={}){
  const env={...process.env};
  delete env.DB_PATH;
  delete env.UPLOAD_DIR;
  const output=execFileSync(process.execPath,['--import','tsx','--import','./src/test-env.ts','--input-type=module','--eval',
    "import {config} from './src/config.ts';console.log(JSON.stringify([config.dbPath,config.uploadDir]))"],
    {cwd:new URL('../',import.meta.url),env:{...env,...overrides},encoding:'utf8'});
  return JSON.parse(output) as [string,string];
}

test('test data shares one temporary directory that is removed on exit',()=>{
  const [db,uploads]=paths(),root=dirname(db);
  assert.equal(dirname(root),tmpdir());
  assert.equal(uploads,join(root,'uploads'));
  assert.equal(existsSync(root),false);
});

test('test data paths respect independent overrides',()=>{
  const [db,uploads]=paths({DB_PATH:':memory:'});
  assert.equal(db,':memory:');
  assert.equal(dirname(dirname(uploads)),tmpdir());
  assert.equal(existsSync(dirname(uploads)),false);
  const custom=join(tmpdir(),'custom-uploads');
  const [generated,kept]=paths({UPLOAD_DIR:custom});
  assert.equal(kept,custom);
  assert.equal(dirname(dirname(generated)),tmpdir());
});
