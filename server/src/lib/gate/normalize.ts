import type { TextSpan } from './types.js';
export interface NormalizedText { readonly original:string;readonly codePoints:readonly string[];readonly nfkc:string;readonly folded:string;readonly compact:string;readonly nfkcToOriginal:readonly number[];toOriginalSpan(span:TextSpan,view?:NormalizedView):TextSpan }
/** Offsets count code points of `nfkc`, or of `folded`, which is shorter where a dotted `i` lost its dot. */
export type NormalizedView='nfkc'|'folded';
export interface CodePointIndex {readonly length:number;toCodePointOffset(utf16Offset:number):number;toUtf16Offset(codePointOffset:number):number;slice(span:TextSpan):string}
const INDEX_CACHE_LIMIT=8,indexCache=new Map<string,CodePointIndex>();let indexBuildCount=0;
function sliceOffset(value:number,length:number):number{if(Number.isNaN(value))return 0;if(value===Infinity)return length;if(value===-Infinity)return 0;const integer=Math.trunc(value);return integer<0?Math.max(length+integer,0):Math.min(integer,length)}
function buildCodePointIndex(text:string):CodePointIndex {const utf16ToCodePoint=new Uint32Array(text.length+1),starts:number[]=[];let utf16=0,codePoint=0;while(utf16<text.length){starts.push(utf16);const width=(text.codePointAt(utf16)??0)>0xffff?2:1;for(let offset=1;offset<=width;offset++)utf16ToCodePoint[utf16+offset]=codePoint+1;utf16+=width;codePoint++}starts.push(text.length);const codePointToUtf16=Uint32Array.from(starts),length=codePoint;return {length,toCodePointOffset(offset){return utf16ToCodePoint[sliceOffset(offset,text.length)]??length},toUtf16Offset(offset){return codePointToUtf16[sliceOffset(offset,length)]??text.length},slice(span){const start=sliceOffset(span.start,length),end=sliceOffset(span.end,length);return end<=start?'':text.slice(codePointToUtf16[start],codePointToUtf16[end])}}}
export function codePointIndex(text:string):CodePointIndex {const cached=indexCache.get(text);if(cached){indexCache.delete(text);indexCache.set(text,cached);return cached}const index=buildCodePointIndex(text);indexBuildCount++;indexCache.set(text,index);if(indexCache.size>INDEX_CACHE_LIMIT)indexCache.delete(indexCache.keys().next().value!);return index}
export function clearCodePointIndexCache():void {indexCache.clear()}
export function getCodePointIndexCacheSize():number{return indexCache.size}
export function getCodePointIndexBuildCount():number{return indexBuildCount}
const COMPACT_IGNORED = /[\p{Z}\p{P}\p{Cf}]/gu;
// A code point joins the cluster before it when its NFKC form starts with a combining mark, a conjoining
// Hangul vowel or final, or one of the Kirat Rai vowel signs that compose with the sign before them.
const ATTACHES=/^[\p{M}\u1160-\u11ff\ud7b0-\ud7ff\u{16d67}\u{16d68}]/u;
// Reordering an unbounded run of marks costs quadratic time, so a cluster takes at most the 30 marks of
// the Stream-Safe Text Format (UAX #15) and the next mark starts a cluster of its own.
const MAX_ATTACHED=30;
// One byte per BMP code point, read from the Unicode data of the running engine when the module loads.
const CHANGES=1,JOINS=2,BMP=new Uint8Array(0x10000);
for(let code=0x80;code<0x10000;code++){
  const point=String.fromCharCode(code),form=point.normalize('NFKC');
  BMP[code]=(form===point?0:CHANGES)|(ATTACHES.test(form)?JOINS:0);
}

// `İ` lowercases to `i` followed by U+0307 in software that knows no Turkish. Both spellings fold to a
// plain `i`, and the dropped dot is the one place where folding changes the number of code points.
const DOTTED_I=/i\u0307/g;
/** Lowercases NFKC text one code point for one code point: `İ` becomes `i` and a final sigma `σ`. */
function lowerCase(nfkc:string):string {
  const text=nfkc.includes('\u0130')?nfkc.replaceAll('\u0130','i'):nfkc;
  let lower=text.toLocaleLowerCase('und');
  if(lower.length!==nfkc.length){
    lower='';
    for(const point of text){
      const one=point.toLocaleLowerCase('und');
      lower+=one.length===point.length&&one.length===(one.codePointAt(0)!>0xffff?2:1)?one:point;
    }
  }
  return lower.includes('\u03c2')?lower.replaceAll('\u03c2','\u03c3'):lower;
}

export function normalizeText(original:string):NormalizedText {
  const source=Array.from(original);
  const map:number[]=new Array(source.length);
  let nfkc='',offset=0,last:number[]|undefined,pending:string|undefined;
  for(let index=0;index<source.length;index++){
    const start=index,point=source[index]!,code=point.charCodeAt(0);
    if(code<128){
      // ASCII is its own form, and nothing below U+0300 joins the cluster before it.
      const next=source[index+1];
      if(next===undefined||next.charCodeAt(0)<0x300){nfkc+=point;if(last)last[offset]=index;map[offset++]=index;continue}
    }
    let raw=point,normalized=pending??(point.length===1&&!(BMP[code]!&CHANGES)?point:point.normalize('NFKC'));
    pending=undefined;
    while(index+1<source.length&&index-start<MAX_ATTACHED){
      const next=source[index+1]!,unit=next.charCodeAt(0);
      if(next.length===1){if(!(BMP[unit]!&JOINS))break}
      else{
        // Nothing in the pictograph planes U+1F000 to U+1FBFF joins a cluster.
        if(unit>=0xd83c&&unit<=0xd83e)break;
        // A supplementary point that stands alone is normalized once: its form starts the next cluster.
        const form=next.normalize('NFKC');
        if(!ATTACHES.test(form)){pending=form;break}
      }
      raw+=next;
      index++;
    }
    if(index!==start){
      last??=map.slice(0,offset);
      normalized=raw.normalize('NFKC');
    }
    nfkc+=normalized;
    const first=offset;
    if(normalized.length===1)map[offset++]=start;
    else for(const _ of normalized)map[offset++]=start;
    if(last)for(let i=first;i<offset;i++)last[i]=index;
  }
  map.length=offset;
  const ends=last??map,lower=lowerCase(nfkc);
  let folded=lower,foldedMap=map,foldedEnds=ends;
  if(lower.includes('i\u0307')){
    // The folded view drops the dot of a dotted `i`, so it gets offsets of its own.
    folded=lower.replace(DOTTED_I,'i');
    foldedMap=[];
    foldedEnds=[];
    let at=0,dotted=false;
    for(const point of lower){
      if(dotted&&point==='\u0307')dotted=false;
      else{foldedMap.push(map[at]!);foldedEnds.push(ends[at]!);dotted=point==='i'}
      at++;
    }
  }
  return {
    original,codePoints:source,nfkc,folded,compact:folded.replace(COMPACT_IGNORED,''),nfkcToOriginal:map,
    toOriginalSpan(span,view='nfkc'){
      const first=view==='folded'?foldedMap:map,final=view==='folded'?foldedEnds:ends;
      if(span.start<0||span.end<=span.start||span.end>first.length)throw new RangeError('gate_invalid_normalized_span');
      return {start:first[span.start]??0,end:(final[span.end-1]??source.length-1)+1};
    }
  };
}
// With the `u` flag a surrogate range leaves the two halves of a pair alone.
const UNPAIRED=/[\ud800-\udfff]/u,EVERY_UNPAIRED=/[\ud800-\udfff]/gu;
/** Replaces each unpaired surrogate with U+FFFD, one code point for one, so that it matches like any character. */
export function wellFormed(text:string):string {return UNPAIRED.test(text)?text.replace(EVERY_UNPAIRED,'\ufffd'):text}
/** Normalizes a rule term the way message text is normalized, so a term always matches its own text. */
export function normalizeTerm(term:string,caseSensitive:boolean):string {
  const text=normalizeText(wellFormed(term));
  return caseSensitive?text.nfkc:text.folded;
}
/** Whether a code point of normalized text joins the cluster before it. */
export function joinsCluster(point:string):boolean {return point.length===1?(BMP[point.charCodeAt(0)]!&JOINS)!==0:ATTACHES.test(point)}
export function cpSpan(text:string,startUtf16:number,endUtf16:number):TextSpan {const index=codePointIndex(text);return {start:index.toCodePointOffset(startUtf16),end:index.toCodePointOffset(endUtf16)} }
export function sliceCodePoints(text:string,span:TextSpan):string{return codePointIndex(text).slice(span)}

export function countCodePoints(text:string):number {
  let count=0;
  for(let offset=0;offset<text.length;count++) {
    offset+=(text.codePointAt(offset)??0)>0xffff?2:1;
  }
  return count;
}
