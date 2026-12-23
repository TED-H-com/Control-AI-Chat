import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { normalizeText } from './normalize.js';
import { KeywordDetector } from './detectors/keyword.js';
import { DefaultGateEngine,deterministicDetectors } from './index.js';
import { resolvePolicy } from './resolve-policy.js';
import type { GateContext,ResolvedRule } from './types.js';

const tenantId='coverage',subject={tenantId,userId:'user',groupIds:[],roles:['member'] as const};
let sequence=0;
function rule(term:string,action:ResolvedRule['action']='flag',options:Record<string,unknown>={}):ResolvedRule{
  return {id:`coverage-${++sequence}`,revision:1,name:term,detectorKind:'keyword',action,passMask:'both',priority:100,scopeType:'org',scopeId:tenantId,config:{terms:[term],regexes:[],...options},failureMode:'closed',sourceOrder:sequence};
}
function context(rules:ResolvedRule[],...texts:string[]):GateContext{
  const parts=texts.map((text,i)=>({id:`part-${i+1}`,source:'user_prompt' as const,text,mimeType:'text/plain',fileId:null,provenance:{}}));
  const policySnapshot=resolvePolicy({tenantId,modelId:'model',subject,pass:'preflight',policyVersion:1,rules,nowMs:0});
  return {evaluationId:'eval',requestId:'request',pass:'preflight',subject,conversationId:null,messageId:null,projectId:null,providerId:'provider',modelId:'model',locale:'en',nowMs:0,parts,policySnapshot,abortSignal:new AbortController().signal,confirmedWarningToken:null,metadata:{}};
}
async function detect(rules:ResolvedRule[],...texts:string[]){
  return (await new KeywordDetector().detect(context(rules,...texts))).matches;
}
async function spans(term:string,text:string){
  return (await detect([rule(term)],text)).map(m=>m.span);
}
const engine=new DefaultGateEngine({detectors:deterministicDetectors()});

test('dotted I preserves keyword offsets, including a match at the end of a part',async()=>{
  for(const text of ['İ apple.','İ apple'])assert.deepEqual(await spans('apple',text),[{start:2,end:7}]);
  assert.deepEqual(await spans('gizli','GİZLİ belge'),[{start:0,end:5}]);
  assert.deepEqual(await spans('İstanbul','İstanbul istanbul ISTANBUL'),[{start:0,end:8},{start:9,end:17},{start:18,end:26}]);
  assert.deepEqual(await spans('ΟΔΟΣ','ΟΔΟΣ και οδος'),[{start:0,end:4},{start:9,end:13}]);
});

test('a dotted I and both spellings of its lowercase form match each other',async()=>{
  const text='İstanbul istanbul ISTANBUL i\u0307stanbul';
  const expected=[{start:0,end:8},{start:9,end:17},{start:18,end:26},{start:27,end:36}];
  for(const term of ['İstanbul','i\u0307stanbul','istanbul','I\u0307STANBUL'])assert.deepEqual(await spans(term,text),expected,term);
  // Software that knows no Turkish lowercases the second İ of a title-cased word to `i` and U+0307.
  assert.deepEqual(await spans('İSTİKLAL','İsti\u0307klal caddesi'),[{start:0,end:9}]);
  assert.deepEqual(await spans('apple','i\u0307 apple i\u0307'),[{start:3,end:8}]);
  const verdict=await engine.evaluate(context([rule('İZMİR','mask',{maskReplacement:'#'})],'izmir İzmir i\u0307zmi\u0307r.'));
  assert.equal(verdict.providerParts?.[0]?.text,'# # #.');
  // A rule that keeps case still tells the spellings apart.
  assert.deepEqual(await detect([rule('i\u0307stanbul','flag',{caseSensitive:true})],'İstanbul istanbul'),[]);
});

test('the folded view keeps its own offsets where a dotted i loses its dot',()=>{
  const result=normalizeText('xi\u0307y İ\u0307 secret');
  assert.equal(result.folded,'xiy i secret');
  assert.equal(Array.from(result.nfkc).length,14);
  assert.deepEqual(result.toOriginalSpan({start:1,end:2},'folded'),{start:1,end:3});
  assert.deepEqual(result.toOriginalSpan({start:6,end:12},'folded'),{start:8,end:14});
  assert.throws(()=>result.toOriginalSpan({start:12,end:13},'folded'),RangeError);
  assert.deepEqual(result.toOriginalSpan({start:12,end:14}),{start:12,end:14});
});

test('a final sigma folds to the medial form, so a term matches wherever it stands in a word',async()=>{
  assert.deepEqual(await spans('ΟΣ','ΟΣΟΣ'),[{start:0,end:2},{start:2,end:4}]);
  assert.deepEqual(await spans('οσ','ΟΔΟΣ οδος οδοσ'),[{start:2,end:4},{start:7,end:9},{start:12,end:14}]);
  const verdict=await engine.evaluate(context([rule('ΟΣ','mask',{maskReplacement:'#'})],'ΟΣΟΣ ΚΟΣΜΟΣ'));
  assert.equal(verdict.providerParts?.[0]?.text,'# Κ#Μ#');
});

test('institution names use aligned folded offsets',async()=>{
  const institution:ResolvedRule={...rule('institution'),detectorKind:'institution_name',failureMode:'open',config:{categories:['medical_facility']}};
  const verdict=await engine.evaluate(context([institution],'İ MAYO CLİNİC'));
  assert.deepEqual(verdict.matches.map(m=>m.span),[{start:2,end:13}]);
  const dotted=await engine.evaluate(context([institution],'i\u0307 Mayo Clinic'));
  assert.deepEqual(dotted.matches.map(m=>m.span),[{start:3,end:14}]);
});

test('folding preserves the normalized point count across every Unicode scalar value',()=>{
  const chunks:string[]=[];
  for(let start=0;start<=0x10ffff;start+=0x800){
    if(start===0xd800)continue;
    chunks.push(String.fromCodePoint(...Array.from({length:0x800},(_,i)=>start+i)));
  }
  const result=normalizeText(chunks.join('')),length=result.nfkcToOriginal.length;
  assert.equal(Array.from(result.nfkc).length,length);
  assert.equal(Array.from(result.folded).length,length);
  const end=0x110000-0x800;
  assert.deepEqual(result.toOriginalSpan({start:length-1,end:length}),{start:end-1,end});
  assert.deepEqual(result.toOriginalSpan({start:length-1,end:length},'folded'),{start:end-1,end});
});

test('each rule and each part has its own match limit',async()=>{
  const pear=rule('pear'),apple=rule('apple','flag',{wholeWord:true,maxMatches:2});
  const together=await detect([pear,apple],'pearls apple apple');
  assert.deepEqual(together.map(m=>m.ruleId),[pear.id,apple.id,apple.id]);
  const parts=await detect([apple],'apple apple','apple apple');
  assert.deepEqual(parts.map(m=>m.partId),['part-1','part-1','part-2','part-2']);
  assert.equal((await detect([apple],'apple apple apple')).length,2);
});

test('mask rewrites every occurrence sent to the provider, even after a flag rule fills its limit',async()=>{
  const mask=rule('Purcell','mask',{wholeWord:true,maxMatches:20,maskReplacement:'company'});
  const flag=rule('item','flag',{maxMatches:20});
  for(const [rules,text,count] of [
    [[mask],'Purcell item '.repeat(25),25],
    [[flag,mask],'item '.repeat(25)+'Purcell and Purcell and Purcell',23]
  ] as const){
    const verdict=await engine.evaluate(context([...rules],text));
    assert.equal(verdict.disposition,'allow_provider_call');
    assert.equal(verdict.matches.length,count);
    assert.equal(verdict.providerParts?.[0]?.text,text.replaceAll('Purcell','company'));
  }
});

test('redact reports every occurrence while flag stays capped',async()=>{
  const text='Purcell '.repeat(25);
  assert.equal((await detect([rule('Purcell','redact',{maxMatches:20})],text)).length,25);
  assert.equal((await detect([rule('Purcell','flag',{maxMatches:20})],text)).length,20);
});

const largeTerms=['secret',...Array.from({length:31},(_,i)=>`filler${i}`)];
test('both keyword matchers cover overlapping rewrites',async()=>{
  for(const terms of [['aba'],['aba',...largeTerms]]){
    const matches=await detect([rule('aba','mask',{terms,maxMatches:1})],'ababa');
    assert.deepEqual(matches.map(m=>m.span),[{start:0,end:3},{start:2,end:5}]);
  }
});

test('capped separator matches prefer the earliest start across terms',async()=>{
  for(const terms of [['bc','abcd'],['bc','abcd',...largeTerms]]){
    const matches=await detect([rule('abcd','flag',{terms,allowSeparators:true,maxMatches:1})],'abcd');
    assert.deepEqual(matches.map(m=>m.span),[{start:0,end:4}]);
  }
  // Only the compact text holds these terms, and the shorter one ends first.
  for(const terms of [['bcdef','abcdefg'],['bcdef','abcdefg',...largeTerms]]){
    const capped=await detect([rule('abcdefg','flag',{terms,allowSeparators:true,maxMatches:1})],'a-b-c-d-e-f-g');
    assert.deepEqual(capped.map(m=>m.span),[{start:0,end:13}]);
    const masked=await detect([rule('abcdefg','mask',{terms,allowSeparators:true,maxMatches:1})],'a-b-c-d-e-f-g');
    assert.deepEqual(masked.map(m=>m.span),[{start:0,end:13},{start:2,end:11}]);
  }
});

test('an occurrence found without separators is not reported again at an overlapping place',async()=>{
  const matches=await detect([rule('top top','flag',{wholeWord:true,allowSeparators:true})],'top top top-top');
  assert.deepEqual(matches.map(m=>m.span),[{start:0,end:7},{start:8,end:15}]);
});

test('separator matching survives lone surrogates and a separator between a base and its mark',async()=>{
  for(const terms of [['secret'],largeTerms]){
    const text='\ud83d-\ude00 '.repeat(6)+'s-e-c-r-e-t';
    const matches=await detect([rule('secret','mask',{terms,allowSeparators:true,wholeWord:true})],text);
    assert.deepEqual(matches.map(m=>m.span),[{start:24,end:35}]);
  }
  for(const terms of [['ガイド'],['ガイド',...largeTerms]]){
    assert.deepEqual((await detect([rule('ガイド','mask',{terms,allowSeparators:true})],'ｶ-ﾞｲﾄﾞ')).map(m=>m.span),[{start:0,end:6}]);
  }
  assert.deepEqual((await detect([rule('señor','mask',{allowSeparators:true})],'s-e-n-\u0303o-r')).map(m=>m.span),[{start:0,end:10}]);
});

test('a mark behind a separated term neither hides the term nor widens its hit',async()=>{
  for(const [term,terms] of [['secret',['secret']],['secret',largeTerms],['resume',['resume']],['resume',['resume',...largeTerms]]] as const){
    const options={terms:[...terms],allowSeparators:true},spaced=Array.from(term).join('-');
    // The variation selector of an emoji, the marks of a keycap, an acute accent used as an apostrophe and a
    // mark on the last separator all follow the term: none of them belongs to it.
    for(const tail of ['  \u203c\ufe0f','   #\ufe0f\u20e3','\u00b4s','-\u0301']){
      assert.deepEqual((await detect([rule(term,'mask',options)],spaced+tail)).map(m=>m.span),[{start:0,end:11}],spaced+tail);
    }
    const whole=await detect([rule(term,'mask',{...options,wholeWord:true})],spaced+' \u203c\ufe0fyes');
    assert.deepEqual(whole.map(m=>m.span),[{start:0,end:11}]);
    // An occurrence without separators is one hit, and the emoji behind it stays in the text.
    const text=`${term} \u203c\ufe0f `.repeat(5001),verdict=await engine.evaluate(context([rule(term,'mask',{...options,maskReplacement:'#'})],text));
    assert.equal(verdict.disposition,'allow_provider_call');
    assert.equal(verdict.providerParts?.[0]?.text,'# \u203c\ufe0f '.repeat(5001));
  }
});

test('a mark joins its base across at most three separators',async()=>{
  const masked=async(term:string,text:string,options:Record<string,unknown>={})=>{
    const found:unknown[]=[];
    for(const terms of [[term],[term,...largeTerms]])found.push((await detect([rule(term,'mask',{terms,allowSeparators:true,...options})],text)).map(m=>m.span));
    assert.deepEqual(found[0],found[1],text);
    return found[0];
  };
  assert.deepEqual(await masked('ガイド','ｶ   ﾞｲﾄﾞ'),[{start:0,end:8}]);
  assert.deepEqual(await masked('ガイド','ｶ    ﾞｲﾄﾞ'),[]);
  assert.deepEqual(await masked('한국어','ᄒ-ᅡ-ᆫ ᄀ-ᅮ-ᆨ 어'),[{start:0,end:13}]);
  // The final consonant is four separators away, so it does not turn `나` into `낙`.
  assert.deepEqual(await masked('가나','가-나    \u11a8'),[{start:0,end:3}]);
  // A separator between a base and its mark inside the term itself.
  assert.deepEqual(await masked('sen-\u0303or','señor'),[{start:0,end:5}]);
  // Without case, an `i` takes up its dot across a separator as it does next to it.
  assert.deepEqual(await masked('İstanbul','i-\u0307-s-t-a-n-b-u-l'),[{start:0,end:17}]);
  assert.deepEqual(await masked('i\u0307stanbul','i-\u0307-s-t-a-n-b-u-l',{caseSensitive:true}),[{start:0,end:17}]);
  assert.deepEqual(await masked('istanbul','i-\u0307-s-t-a-n-b-u-l',{caseSensitive:true}),[]);
});

test('a separated term is found as it is written and as it reads without its separators',async()=>{
  const masked=async(term:string,text:string)=>{
    const found:unknown[]=[];
    for(const terms of [[term],[term,...largeTerms]])found.push((await detect([rule(term,'mask',{terms,allowSeparators:true})],text)).map(m=>m.span));
    assert.deepEqual(found[0],found[1],text);
    return found[0];
  };
  // An acute accent on its own is a space and a mark. Without the space the mark follows the `S`, and the
  // term reads `iŚs1`: both spellings are searched, although the second is short for a separated term.
  assert.deepEqual(await masked('iS´s1','i.S´s 1'),[{start:0,end:7}]);
  assert.deepEqual(await masked('iS´s1','i.Ś.s.1'),[{start:0,end:7}]);
  // The mark behind the last separator would join the `s`, so this text matches only as it is written.
  assert.deepEqual(await masked('cafe´s','c.a.f.e´s-́'),[{start:0,end:9}]);
  assert.deepEqual(await masked('cafe´s','c.a.f.é.s'),[{start:0,end:9}]);
});

test('an unpaired surrogate in a term matches one in the text and nothing inside a pair',async()=>{
  for(const terms of [['\ude00X'],['\ude00X',...largeTerms]])assert.deepEqual(await detect([rule('x','mask',{terms})],'😀X'),[]);
  for(const terms of [['x\udfff'],['x\udfff',...largeTerms]]){
    assert.deepEqual((await detect([rule('x','mask',{terms})],'x\udfff x\udfff')).map(m=>m.span),[{start:0,end:2},{start:3,end:5}]);
  }
});

test('a rule that keeps case counts the dot of a dotted i as a character',async()=>{
  for(const terms of [['apple'],['apple',...largeTerms]]){
    const matches=await detect([rule('apple','mask',{terms,caseSensitive:true})],'i\u0307 apple!');
    assert.deepEqual(matches.map(m=>m.span),[{start:3,end:8}]);
  }
});

test('nested terms are all reported, and the earliest start wins however many hits end before it',async()=>{
  const nested=await detect([rule('abcde','mask',{terms:['abcde','bcde','cde','de',...largeTerms]})],'abcde');
  assert.deepEqual(nested.map(m=>m.span),[{start:0,end:5},{start:1,end:5},{start:2,end:5},{start:3,end:5}]);
  // Every shorter term ends inside the long one, which starts first and ends last.
  const terms=['b'+'a'.repeat(150),...Array.from({length:146},(_,i)=>'a'.repeat(i+5))];
  const capped=await detect([rule('b','flag',{terms,allowSeparators:true,maxMatches:1})],'b'+'-a'.repeat(150));
  assert.deepEqual(capped.map(m=>m.span),[{start:0,end:301}]);
});

test('a new revision of a rule replaces its compiled terms',async()=>{
  const first=rule('alpha'),second={...first,revision:2,config:{...first.config,terms:['beta']}};
  assert.deepEqual((await detect([first],'alpha beta')).map(m=>m.span),[{start:0,end:5}]);
  assert.deepEqual((await detect([second],'alpha beta')).map(m=>m.span),[{start:6,end:10}]);
  assert.deepEqual((await detect([first],'alpha beta')).map(m=>m.span),[{start:0,end:5}]);
});

test('a term with a long run of marks matches its own text',async()=>{
  const term='AB'+'\u0301'.repeat(30)+'\uff9e';
  for(const terms of [[term],[term,...largeTerms]]){
    const matches=await detect([rule(term,'mask',{terms})],term+' and '+term);
    assert.deepEqual(matches.map(m=>m.span),[{start:0,end:33},{start:38,end:71}]);
  }
});

test('hits inside one source character and terms that fold alike count as one occurrence',async()=>{
  const numerals='Ⅲ '.repeat(5001);
  for(const allowSeparators of [false,true]){
    const verdict=await engine.evaluate(context([rule('ii','mask',{allowSeparators,maskReplacement:'#'})],numerals));
    assert.equal(verdict.disposition,'allow_provider_call');
    assert.equal(verdict.providerParts?.[0]?.text,'# '.repeat(5001));
  }
  for(const terms of [['Secret','secret'],['Secret','secret',...largeTerms]]){
    const text='secret '.repeat(6000),verdict=await engine.evaluate(context([rule('secret','mask',{terms,maskReplacement:'#'})],text));
    assert.equal(verdict.disposition,'allow_provider_call');
    assert.equal(verdict.providerParts?.[0]?.text,'# '.repeat(6000));
  }
});

test('small and large rules filter boundaries and separator gaps before counting accepted hits',async()=>{
  for(const terms of [['secret'],largeTerms]){
    const options={terms,wholeWord:true,maxMatches:1,allowSeparators:true};
    const text='secretary s    ecret s-e-c-r-e-t secret s.e.c.r.e.t';
    const flagged=await detect([rule('secret','flag',options)],text);
    assert.deepEqual(flagged.map(m=>m.span),[{start:21,end:32}]);
    const masked=await detect([rule('secret','mask',options)],text);
    assert.deepEqual(masked.map(m=>m.span),[{start:21,end:32},{start:33,end:39},{start:40,end:51}]);
    assert.equal((await detect([rule('secret','redact',{terms,maxMatches:1})],'secret '.repeat(25))).length,25);
  }
});

test('10,000 distinct rewrites are allowed and one more fails closed before provider transport',async()=>{
  const mask=rule('secret','mask',{maxMatches:1,allowSeparators:true,wholeWord:true});
  const text='secret '.repeat(10000);
  assert.equal((await detect([mask],text)).length,10000);
  const allowed=await engine.evaluate(context([mask],text));
  assert.equal(allowed.disposition,'allow_provider_call');
  assert.equal(allowed.providerParts?.[0]?.text,'[MASKED] '.repeat(10000));
  const overflow=context([mask],text+'s-e-c-r-e-t');
  await assert.rejects(new KeywordDetector().detect(overflow),{message:'gate_keyword_match_limit'});
  const verdict=await engine.evaluate(overflow);
  assert.equal(verdict.action,'block');
  assert.equal(verdict.disposition,'blocked');
  assert.equal(verdict.providerParts,null);
  const redact=rule('secret','redact',{terms:largeTerms});
  await assert.rejects(detect([redact],text+'secret'),{message:'gate_keyword_match_limit'});
});

test('composed terms cover all source points in each matching cluster',async()=>{
  for(const [term,text] of [['ガイド','ｶﾞｲﾄﾞ'],['ガイド','カ\u3099イド'],['café','cafe\u0301'],['cafe\u0301','café'],['한국','한국'],['secret','secret\u0301']] as const){
    assert.deepEqual(await spans(term,text),[{start:0,end:Array.from(text).length}],text);
  }
  assert.deepEqual(await spans('カイト','ｶｲﾄﾞ'),[]);
  assert.deepEqual(await spans('cafe','cafe\u0301'),[]);
});

test('cluster normalization agrees with whole-string NFKC on mixed scripts',()=>{
  for(const text of ['a\u0301\u0323','a\u0323\u0301','ｶﾞｲﾄﾞ パ ハ\u309a','한국 \uffa1\uffc2','น้ำ กำ','हिन्दी क़','اَلْعَرَبِيَّةُ','✈️ 👩‍💻 🏳️‍🌈']){
    assert.equal(normalizeText(text).nfkc,text.normalize('NFKC'),text);
  }
});

function perPoint(text:string){
  const points=Array.from(text),map:number[]=[];
  let nfkc='';
  points.forEach((point,i)=>{
    const normalized=point.charCodeAt(0)<128?point:point.normalize('NFKC');
    nfkc+=normalized;
    for(const _ of normalized)map.push(i);
  });
  // The previous algorithm kept a final sigma apart from the medial form.
  const folded=nfkc.toLocaleLowerCase('und').replaceAll('ς','σ');
  return {nfkc,folded,compact:folded.replace(/[\p{Z}\p{P}\p{Cf}]/gu,''),map};
}

test('ordinary text retains the previous per-point normalization and spans',()=>{
  for(const text of ['','ASCII 42: hello!','Ｆｕｌｌ ㈱ ﬃ ㍿','東京 カナ 한글 ｶﾅ','🚀𠮷.\u200dß ΟΔΟΣ','\ud800a\udcff']){
    const old=perPoint(text),result=normalizeText(text);
    assert.equal(result.nfkc,old.nfkc);
    assert.equal(result.folded,old.folded);
    assert.equal(result.compact,old.compact);
    assert.deepEqual(result.nfkcToOriginal,old.map);
    for(let start=0;start<old.map.length;start++)for(let end=start+1;end<=old.map.length;end++){
      assert.deepEqual(result.toOriginalSpan({start,end}),{start:old.map[start],end:old.map[end-1]!+1});
    }
  }
});

test('every code point that can reorder or compose with the one before it joins that cluster',()=>{
  // Derived from the Unicode data of the running engine, so a later Unicode version cannot outgrow the rule unnoticed.
  const trailing=new Set<string>(),scalars:string[]=[];
  for(let code=0;code<=0x10ffff;code++){
    if(code>=0xd800&&code<=0xdfff)continue;
    const point=String.fromCodePoint(code),parts=Array.from(point.normalize('NFD'));
    scalars.push(point);
    for(let i=1;i<parts.length;i++)trailing.add(parts[i]!);
  }
  const reorders=(point:string)=>(point+'̴').normalize('NFD')!==point+'̴'||('́'+point).normalize('NFD')!=='́'+point;
  let joined=0;
  for(const point of scalars){
    const first=String.fromCodePoint(point.normalize('NFKD').codePointAt(0)!);
    if(!trailing.has(first)&&!reorders(first))continue;
    joined++;
    assert.deepEqual(normalizeText('a'+point).toOriginalSpan({start:0,end:1}),{start:0,end:2},`U+${point.codePointAt(0)!.toString(16)}`);
  }
  assert.ok(joined>1000);
  for(const text of ['\u{16d63}\u{16d67}','\u{16d67}\u{16d67}','\u{16d63}\u{16d68}','x\u{16d63}\u{16d67}\u{16d67}y'])assert.equal(normalizeText(text).nfkc,text.normalize('NFKC'));
});

test('a hostile run of combining marks is normalized in bounded clusters',async()=>{
  const marks='̣́'.repeat(100_000),text='secret'+marks+' secret',started=performance.now();
  const result=normalizeText(text),points=Array.from(result.nfkc).length;
  assert.equal(result.nfkcToOriginal.length,points);
  assert.equal(Array.from(result.folded).length,points);
  // The first cluster takes the base and 30 marks; each later cluster holds at most 31 points.
  assert.deepEqual(result.toOriginalSpan({start:5,end:6}),{start:5,end:36});
  let widest=0;
  for(let i=0;i<points;i++){const span=result.toOriginalSpan({start:i,end:i+1});widest=Math.max(widest,span.end-span.start)}
  assert.equal(widest,31);
  assert.deepEqual(await spans('secret',text),[{start:200_007,end:200_013}]);
  // Whole-string normalization of this input takes most of a minute.
  assert.ok(performance.now()-started<10_000);
});

test('a rejected whole-word candidate does not hide an overlapping occurrence',async()=>{
  for(const terms of [['no no'],['no no',...largeTerms]]){
    assert.deepEqual((await detect([rule('no no','block',{terms,wholeWord:true})],'piano no no')).map(m=>m.span),[{start:6,end:11}]);
  }
  assert.equal((await detect([rule('aa','flag')],'aaaa')).length,2);
});

test('every code point after common bases normalizes as whole-string NFKC does',()=>{
  // The pictograph planes are taken on trust by the look-ahead, and the BMP is read from a table built at first use.
  const ranges=[[0x80,0xd7ff],[0xe000,0xffff],[0x1f000,0x1fbff]] as const;
  for(const base of ['a','\u304b','\u30cf','\u1100','\uac00']){
    let text='';
    for(const [from,to] of ranges)for(let code=from;code<=to;code++)text+=base+String.fromCodePoint(code);
    assert.equal(normalizeText(text).nfkc,text.normalize('NFKC'));
  }
});
