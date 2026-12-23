import assert from 'node:assert/strict';
import test from 'node:test';
import { POSTFLIGHT_STREAM_HOLDBACK_CODE_POINTS as keep } from '../../lib/gate/engine.js';
import { planStreamRelease } from './stream-release.js';

function release(raw:string,flush:boolean){
  const {displayText:released,rawTail:tail}=planStreamRelease(raw,{decisionId:'d',action:'allow',protectedItemCount:0,effectiveText:raw},flush);
  return {released,tail};
}

test('plain stream holds the same suffix as code point iteration, including isolated surrogates',()=>{
  for(const left of ['','中','🌳','\ud800','\udc00']){
    for(const right of ['x','🌳','\ud800','\udc00']){
      const raw='a'.repeat(19)+left+right+'🍎'.repeat(keep-1);
      const points=Array.from(raw);
      assert.deepEqual(release(raw,false),{released:points.slice(0,-keep).join(''),tail:points.slice(-keep).join('')});
      assert.deepEqual(release(raw,true),{released:raw,tail:''});
    }
  }
});
