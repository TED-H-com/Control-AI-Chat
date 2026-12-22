import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeText } from './normalize.js';

test('normalization retains every source offset across expansions, marks and unpaired surrogates',()=>{
  for(const input of ['', 'Ａﬃ𠮷 İ，e\u0301\u200D\ud800', 'a'.repeat(500)+'㍿', '🚀.Z\udcff']){
    const points=Array.from(input);
    const expected=points.flatMap((cp,i)=>Array.from(cp.normalize('NFKC'),value=>({value,i})));
    const result=normalizeText(input);
    const folded=expected.map(x=>x.value).join('').toLocaleLowerCase('und');
    assert.equal(result.folded,folded);
    assert.equal(result.compact,Array.from(folded).filter(cp=>!/[\p{Z}\p{P}\p{Cf}]/u.test(cp)).join(''));
    assert.deepEqual(result.nfkcToOriginal,expected.map(x=>x.i));
    expected.forEach(({i},start)=>assert.deepEqual(result.toOriginalSpan({start,end:start+1}),{start:i,end:i+1}));
  }
});
