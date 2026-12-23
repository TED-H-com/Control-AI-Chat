import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeText } from './normalize.js';

test('normalization maps every output point to its full source cluster',()=>{
  for(const clusters of [[],['Ａ','ﬃ','𠮷',' ','İ','，','e\u0301','\u200D','\ud800'],[...'a'.repeat(500),'㍿'],['🚀','.','Z','\udcff'],
    ['ｶﾞ','ｲ','ﾄﾞ','한','\uffa1\uffc2','a\u0301\u0323','ﬃ\u0301','t\u0301','✈️','Z']]){
    let offset=0;
    const expected=clusters.flatMap(raw=>{
      const start=offset;
      offset+=Array.from(raw).length;
      return Array.from(raw.normalize('NFKC'),value=>({value,start,end:offset}));
    });
    const result=normalizeText(clusters.join(''));
    const nfkc=expected.map(x=>x.value).join(''),folded=nfkc.replaceAll('İ','i').toLocaleLowerCase('und');
    assert.equal(result.nfkc,nfkc);
    assert.equal(result.folded,folded);
    assert.equal(result.compact,Array.from(folded).filter(cp=>!/[\p{Z}\p{P}\p{Cf}]/u.test(cp)).join(''));
    assert.deepEqual(result.nfkcToOriginal,expected.map(x=>x.start));
    expected.forEach(({start,end},i)=>assert.deepEqual(result.toOriginalSpan({start:i,end:i+1}),{start,end}));
  }
});
