import type { TextSpan } from './types.js';
export interface NormalizedText { readonly original:string;readonly codePoints:readonly string[];readonly nfkc:string;readonly folded:string;readonly compact:string;readonly nfkcToOriginal:readonly number[];toOriginalSpan(span:TextSpan,view?:NormalizedView):TextSpan }
/**
 * Offsets count code points of `nfkc`, or of `folded`, which differs in length where a dotted `i` lost its
 * dot or a lowercase letter composed with a mark that its capital keeps apart.
 */
export type NormalizedView='nfkc'|'folded';
export interface CodePointIndex {readonly length:number;toCodePointOffset(utf16Offset:number):number;toUtf16Offset(codePointOffset:number):number;slice(span:TextSpan):string}
const INDEX_CACHE_LIMIT=8,indexCache=new Map<string,CodePointIndex>();let indexBuildCount=0;
function sliceOffset(value:number,length:number):number{if(Number.isNaN(value))return 0;if(value===Infinity)return length;if(value===-Infinity)return 0;const integer=Math.trunc(value);return integer<0?Math.max(length+integer,0):Math.min(integer,length)}
function buildCodePointIndex(text:string):CodePointIndex {const utf16ToCodePoint=new Uint32Array(text.length+1),starts:number[]=[];let utf16=0,codePoint=0;while(utf16<text.length){starts.push(utf16);const width=(text.codePointAt(utf16)??0)>0xffff?2:1;for(let offset=1;offset<=width;offset++)utf16ToCodePoint[utf16+offset]=codePoint+1;utf16+=width;codePoint++}starts.push(text.length);const codePointToUtf16=Uint32Array.from(starts),length=codePoint;return {length,toCodePointOffset(offset){return utf16ToCodePoint[sliceOffset(offset,text.length)]??length},toUtf16Offset(offset){return codePointToUtf16[sliceOffset(offset,length)]??text.length},slice(span){const start=sliceOffset(span.start,length),end=sliceOffset(span.end,length);return end<=start?'':text.slice(codePointToUtf16[start],codePointToUtf16[end])}}}
// V8 hashes a string of more than 16,383 units by its length alone, so a look-up in the map compares a long
// key with the other keys of that length, one character after another. The text that was asked for last is
// therefore answered without a look-up.
let recentText:string|undefined,recentIndex:CodePointIndex|undefined;
export function codePointIndex(text:string):CodePointIndex {
  if(recentIndex&&text===recentText)return recentIndex;
  let index=indexCache.get(text);
  if(index)indexCache.delete(text);
  else{index=buildCodePointIndex(text);indexBuildCount++}
  indexCache.set(text,index);
  if(indexCache.size>INDEX_CACHE_LIMIT)indexCache.delete(indexCache.keys().next().value!);
  recentText=text;
  recentIndex=index;
  return index;
}
export function clearCodePointIndexCache():void {indexCache.clear();recentText=recentIndex=undefined}
export function getCodePointIndexCacheSize():number{return indexCache.size}
export function getCodePointIndexBuildCount():number{return indexBuildCount}
const COMPACT_IGNORED = /[\p{Z}\p{P}\p{Cf}]/gu;
// A code point joins the cluster before it when its NFKC form starts with a combining mark, a conjoining
// Hangul vowel or final, or one of the Kirat Rai vowel signs that compose with the sign before them.
// The ranges name the assigned Hangul vowels and finals only.
const ATTACHES=/^[\p{M}\u1160-\u11ff\ud7b0-\ud7c6\ud7cb-\ud7fb\u{16d67}\u{16d68}]/u;
// Reordering an unbounded run of marks costs quadratic time, so a cluster takes at most the 30 marks of
// the Stream-Safe Text Format (UAX #15) and the next mark starts a cluster of its own.
export const MAX_ATTACHED=30;
// One byte per BMP code point, read from the Unicode data of the running engine when the module loads.
const CHANGES=1,JOINS=2,BMP=new Uint8Array(0x10000);
for(let code=0x80;code<0x10000;code++){
  const point=String.fromCharCode(code),form=point.normalize('NFKC');
  BMP[code]=(form===point?0:CHANGES)|(ATTACHES.test(form)?JOINS:0);
}

// `İ` lowercases to `i` followed by U+0307 in software that knows no Turkish. Every spelling folds to a
// plain `i`: an `i` loses the dots above it.
const DOT='\u0307';
// Canonical order puts a mark below or beside a letter before a dot above it, so a dot behind such a mark
// still belongs to the letter. A mark above keeps a later dot away from it.
function passesDot(mark:string):boolean {return (DOT+mark).normalize('NFD').charAt(0)!==DOT}
// The cluster is taken apart first: an `i` under a dot may stand inside a composed letter such as `ị`.
function undot(cluster:string):string {
  if(!cluster.includes(DOT))return cluster;
  const points=Array.from(cluster.normalize('NFD'));
  let dropped=false;
  for(let at=0;at<points.length;at++){
    if(points[at]!=='i')continue;
    for(let next=at+1;next<points.length;){
      const point=points[next]!;
      if(point===DOT){points.splice(next,1);dropped=true}
      else if(passesDot(point))next++;
      else break;
    }
  }
  return dropped?points.join(''):cluster;
}
// A letter that lowercasing changes, followed by a mark: the lowercase letter may compose with the mark
// although the capital does not, as `J` and `j` do with a caron.
const CASED_MARK=/\p{Changes_When_Lowercased}\p{M}/u;
/**
 * Composes a cluster again after its code points changed. A cluster of the folded view also loses the dots
 * of a dotted `i`, so folding a folded cluster again changes nothing.
 */
export function composeCluster(cluster:string,folded:boolean):string {
  return (folded?undot(cluster):cluster).normalize('NFKC');
}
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
  // A capital stands before a mark only in a cluster that took the mark in, and `last` exists once there
  // is such a cluster: text without one is not searched for the pair.
  if(lower.includes(DOT)||(last&&lower!==nfkc&&CASED_MARK.test(nfkc))){
    // Folding can change the length of a cluster, so each cluster is composed again and the folded view
    // gets offsets of its own. Code points of one cluster share one place in `map`.
    folded='';
    foldedMap=[];
    foldedEnds=[];
    const points=Array.from(lower);
    for(let at=0,next=0;at<points.length;at=next){
      for(next=at+1;next<points.length&&map[next]===map[at];)next++;
      const piece=next-at>1?composeCluster(points.slice(at,next).join(''),true):points[at]!;
      folded+=piece;
      for(const _ of piece){foldedMap.push(map[at]!);foldedEnds.push(ends[at]!)}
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
