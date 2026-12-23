import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { normalizeBounded,type NormalizationForm } from './unicode.js';

const FORMS:NormalizationForm[]=['NFC','NFD','NFKC','NFKD'];
// A code point that reorders around another mark has a combining class, read here from the Unicode data of
// the running engine: U+0334 has class 1 and U+0301 class 230.
const reorders=(point:string)=>(point+'\u0334').normalize('NFD')!==point+'\u0334'||('\u0301'+point).normalize('NFD')!=='\u0301'+point;
const startsRun=(point:string)=>reorders(String.fromCodePoint(point.normalize('NFKD').codePointAt(0)!));
const isMark=(point:string)=>/^\p{M}/u.test(point)||startsRun(point);
function pieces(text:string):string[] {
  const out:string[]=[];
  let piece='',run=0;
  for(const point of text){
    if(!isMark(point))run=0;
    else if(++run>30){out.push(piece);piece='';run=1}
    piece+=point;
  }
  out.push(piece);
  return out;
}

test('ordinary text is normalized exactly as String.prototype.normalize does',()=>{
  const samples=['','plain ASCII','café é ﬃ Ａ','ｶﾞｲﾄﾞ 한','ạ́ ạ́',
    'ẹ́'.repeat(2000),'x'+'́'.repeat(30)+'y'.repeat(2000),'̣́'.repeat(400),'ｶﾞ'.repeat(2000),'x'+'́ﾞ'.repeat(15)+'y'.repeat(2000)];
  for(const text of samples)for(const form of FORMS)assert.equal(normalizeBounded(text,form),text.normalize(form));
});

test('a long run of combining marks is normalized in pieces of at most 30 marks',()=>{
  const text='a'+'̣́'.repeat(600)+'b́';
  const marks=Array.from('̣́'.repeat(600)),expected=['a'+marks.slice(0,30).join('')];
  for(let at=30;at<marks.length;at+=30)expected.push(marks.slice(at,at+30).join(''));
  expected[expected.length-1]+='b́';
  assert.deepEqual(pieces(text),expected);
  for(const form of FORMS)assert.equal(normalizeBounded(text,form),expected.map(piece=>piece.normalize(form)).join(''));
  assert.equal(normalizeBounded(text,'NFC').endsWith('b́'.normalize('NFC')),true);
  // The 31st mark of a run is the first that is cut off: a dot below at that place stays behind the accents.
  const base='z'.repeat(1000)+'a';
  assert.equal(normalizeBounded(base+'\u0301'.repeat(30)+'\u0323','NFC').charAt(1000),'\u00e1');
  assert.equal(normalizeBounded(base+'\u0301'.repeat(29)+'\u0323','NFC').charAt(1000),'\u1ea1');
});

test('the only letters that turn into reordering marks are the two halfwidth sound marks',()=>{
  // normalizeBounded names these two beside the marks. A later Unicode version that adds another fails here.
  const letters:string[]=[];
  for(let code=0;code<=0x10ffff;code++){
    if(code>=0xd800&&code<=0xdfff)continue;
    const point=String.fromCodePoint(code);
    if(!/^\p{M}/u.test(point)&&startsRun(point))letters.push(point);
  }
  assert.deepEqual(letters,['\uff9e','\uff9f']);
});

test('hostile mark runs are normalized in linear time',()=>{
  // Whole-string normalization of any of these takes minutes; the bound leaves a wide margin for slow runners.
  for(const text of ['a'+'̣́'.repeat(250_000),'a'+'́ﾞ'.repeat(100_000),'a'+'\u0301\uff9f'.repeat(100_000),'ﾟ'.repeat(50_000)+'́'.repeat(50_000)]){
    const expected=pieces(text),started=performance.now();
    const results=FORMS.map(form=>normalizeBounded(text,form));
    assert.ok(performance.now()-started<10_000);
    FORMS.forEach((form,i)=>assert.equal(results[i],expected.map(piece=>piece.normalize(form)).join('')));
    assert.notEqual(results[2],text);
  }
});
