import type { TextSpan } from './types.js';
export interface NormalizedText { readonly original:string;readonly codePoints:readonly string[];readonly nfkc:string;readonly folded:string;readonly compact:string;readonly nfkcToOriginal:readonly number[];toOriginalSpan(span:TextSpan):TextSpan }
export interface CodePointIndex {readonly length:number;toCodePointOffset(utf16Offset:number):number;toUtf16Offset(codePointOffset:number):number;slice(span:TextSpan):string}
const INDEX_CACHE_LIMIT=8,indexCache=new Map<string,CodePointIndex>();let indexBuildCount=0;
function sliceOffset(value:number,length:number):number{if(Number.isNaN(value))return 0;if(value===Infinity)return length;if(value===-Infinity)return 0;const integer=Math.trunc(value);return integer<0?Math.max(length+integer,0):Math.min(integer,length)}
function buildCodePointIndex(text:string):CodePointIndex {const utf16ToCodePoint=new Uint32Array(text.length+1),starts:number[]=[];let utf16=0,codePoint=0;while(utf16<text.length){starts.push(utf16);const width=(text.codePointAt(utf16)??0)>0xffff?2:1;for(let offset=1;offset<=width;offset++)utf16ToCodePoint[utf16+offset]=codePoint+1;utf16+=width;codePoint++}starts.push(text.length);const codePointToUtf16=Uint32Array.from(starts),length=codePoint;return {length,toCodePointOffset(offset){return utf16ToCodePoint[sliceOffset(offset,text.length)]??length},toUtf16Offset(offset){return codePointToUtf16[sliceOffset(offset,length)]??text.length},slice(span){const start=sliceOffset(span.start,length),end=sliceOffset(span.end,length);return end<=start?'':text.slice(codePointToUtf16[start],codePointToUtf16[end])}}}
export function codePointIndex(text:string):CodePointIndex {const cached=indexCache.get(text);if(cached){indexCache.delete(text);indexCache.set(text,cached);return cached}const index=buildCodePointIndex(text);indexBuildCount++;indexCache.set(text,index);if(indexCache.size>INDEX_CACHE_LIMIT)indexCache.delete(indexCache.keys().next().value!);return index}
export function clearCodePointIndexCache():void {indexCache.clear()}
export function getCodePointIndexCacheSize():number{return indexCache.size}
export function getCodePointIndexBuildCount():number{return indexBuildCount}
const COMPACT_IGNORED = /[\p{Z}\p{P}\p{Cf}]/gu;

export function normalizeText(original:string):NormalizedText {
  const source=Array.from(original);
  const map:number[]=new Array(source.length);
  let nfkc='',offset=0;
  // Normalize each source point independently so combining marks retain their own spans.
  for(let index=0;index<source.length;index++){
    const point=source[index]!;
    const normalized=point.charCodeAt(0)<128?point:point.normalize('NFKC');
    nfkc+=normalized;
    if(normalized.length===1)map[offset++]=index;
    else for(const _ of normalized)map[offset++]=index;
  }
  map.length=offset;
  const folded=nfkc.toLocaleLowerCase('und');
  return {
    original,codePoints:source,nfkc,folded,compact:folded.replace(COMPACT_IGNORED,''),nfkcToOriginal:map,
    toOriginalSpan(span){
      if(span.start<0||span.end<=span.start||span.end>map.length)throw new RangeError('gate_invalid_normalized_span');
      return {start:map[span.start]??0,end:(map[span.end-1]??source.length-1)+1};
    }
  };
}
export function cpSpan(text:string,startUtf16:number,endUtf16:number):TextSpan {const index=codePointIndex(text);return {start:index.toCodePointOffset(startUtf16),end:index.toCodePointOffset(endUtf16)} }
export function sliceCodePoints(text:string,span:TextSpan):string{return codePointIndex(text).slice(span)}

export function countCodePoints(text:string):number {
  let count=0;
  for(let offset=0;offset<text.length;count++) {
    offset+=(text.codePointAt(offset)??0)>0xffff?2:1;
  }
  return count;
}
