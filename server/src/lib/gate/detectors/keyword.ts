import { performance } from 'node:perf_hooks';import { AhoCorasick } from '../aho-corasick.js';import { MAX_ATTACHED,codePointIndex,composeCluster,cpSpan,joinsCluster,normalizeTerm,normalizeText,wellFormed } from '../normalize.js';import { applicableRules,makeMatch } from '../match.js';import type { Detector,DetectorMatch,GateContext,ResolvedRule,TextSpan } from '../types.js';
interface KeywordConfig {terms:string[];regexes:string[];caseSensitive:boolean;unicodeNormalize:boolean;wholeWord:boolean;allowSeparators:boolean;maxMatches:number}
// One compiled entry for each rule. A new revision replaces the old one, and the rule that was used
// longest ago leaves when the cache is full.
const CACHE_LIMIT=1024,cache=new Map<string,{revision:number;terms:string[];aho:AhoCorasick|null;regexes:RegExp[];eligible:string[];compactAho:AhoCorasick|null}>();
export function getKeywordCacheSize():number {return cache.size}
// The most hits, or places of hits, that the last search held at one time.
let held=0;
export function getKeywordHitsHeld():number {return held}
/** Tenant regexes remain fail-closed until a linear-time RE2 engine is available on ARM64. */
export function validateRegex(source:string):void {void source;throw new Error('gate_regex_engine_unavailable')}
function config(rule:ResolvedRule):KeywordConfig {const c=rule.config;const terms=Array.isArray(c.terms)&&c.terms.every(x=>typeof x==='string')?c.terms:[];const regexes=Array.isArray(c.regexes)&&c.regexes.every(x=>typeof x==='string')?c.regexes:[];if(terms.length>50000||regexes.length>200)throw new Error('gate_keyword_limit');for(const term of terms){const n=Array.from(term).length;if(n<2||n>256)throw new Error('gate_invalid_term')}for(const regex of regexes)validateRegex(regex);return {terms,regexes,caseSensitive:c.caseSensitive===true,unicodeNormalize:c.unicodeNormalize!==false,wholeWord:c.wholeWord===true,allowSeparators:c.allowSeparators===true,maxMatches:typeof c.maxMatches==='number'&&!Number.isNaN(c.maxMatches)?Math.max(1,Math.min(1000,Math.ceil(c.maxMatches))):100}}
const CJK=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u,SEPARATOR=/[\p{Z}\p{P}\p{Cf}]/u,MAX_SEPARATOR_GAP=3;function separatorEligible(term:string):boolean{const length=Array.from(term).length;return length>=5||(length>=2&&CJK.test(term))}
function compiled(rule:ResolvedRule,c:KeywordConfig){
  let item=cache.get(rule.id);
  cache.delete(rule.id);
  if(item?.revision!==rule.revision){
    // Terms that normalize alike are one term.
    const terms=[...new Set(c.terms.map(term=>normalizeTerm(term,c.caseSensitive)))];
    // A term without its separators is searched as it stands and normalized again: a mark may now follow
    // its base, and text is read both ways. A term is long enough for this if either form is, or its
    // lowercase spelling, where `İ` is two code points and a capital may keep a mark apart.
    const strip=(term:string)=>Array.from(term).filter(point=>!SEPARATOR.test(point)).join('');
    const eligible=[...new Set(c.allowSeparators?c.terms.flatMap(term=>{
      const form=strip(normalizeTerm(term,c.caseSensitive)),forms=[form,normalizeTerm(form,c.caseSensitive)];
      if(forms.some(separatorEligible))return forms;
      const spelled=wellFormed(term).normalize('NFKC');
      return separatorEligible(strip(c.caseSensitive?spelled:spelled.toLocaleLowerCase('und')))?forms:[];
    }):[])];
    item={revision:rule.revision,terms,aho:terms.length>=32?new AhoCorasick(terms):null,regexes:c.regexes.map(x=>new RegExp(x,`gu${c.caseSensitive?'':'i'}`)),eligible,compactAho:terms.length>=32&&eligible.length?new AhoCorasick(eligible):null};
  }
  cache.set(rule.id,item);
  if(cache.size>CACHE_LIMIT)cache.delete(cache.keys().next().value!);
  return item;
}
function boundary(points:string[],start:number,end:number):boolean{return (start===0||!/[\p{L}\p{N}_]/u.test(points[start-1]??''))&&(end===points.length||!/[\p{L}\p{N}_]/u.test(points[end]??''))}
/**
 * Text without its separators. `first` and `last` give the range of `points` behind each of its code
 * points, and `breaks` counts the gaps of more than `MAX_SEPARATOR_GAP` separators up to each of them.
 */
interface Compact {text:string;first:number[];last:number[];breaks:number[];joins:boolean}
// A mark, or a Hangul vowel or final, that at most `MAX_SEPARATOR_GAP` separators keep away from the
// cluster before it can be read with that cluster or on its own. Without `join` it stays a code point of
// its own, and `joins` tells whether there is one that could join. With `join` such a cluster is composed
// again as the normalizer composes one, so that `ｶ-ﾞ` reads as `ガ`: `joins` tells whether any cluster
// changed, and every code point of a changed cluster stands for the whole of it. A cluster takes at most
// `MAX_ATTACHED` marks here too, which bounds both the work and the text behind one code point.
function withoutSeparators(points:readonly string[],join:boolean,folded:boolean):Compact {
  const kept:string[]=[],first:number[]=[],last:number[]=[],breaks:number[]=[];
  // The cluster in progress starts at `base` in `kept`, `marks` counts what joined it and `apart` tells
  // whether separators stand inside it. `previous` is the place of the last kept code point.
  let joins=false,base=0,marks=0,apart=false,previous=-1;
  function close():void {
    if(!apart)return;
    apart=false;
    const cluster=kept.slice(base).join(''),whole=composeCluster(cluster,folded);
    if(whole===cluster)return;
    const from=first[base]!,gaps=breaks[base]!;
    kept.length=first.length=last.length=breaks.length=base;
    for(const point of whole){kept.push(point);first.push(from);last.push(previous);breaks.push(gaps)}
    joins=true;
  }
  points.forEach((point,index)=>{
    if(SEPARATOR.test(point))return;
    const gap=previous<0?0:index-previous-1;
    if(previous>=0&&gap<=MAX_SEPARATOR_GAP&&marks<MAX_ATTACHED&&joinsCluster(point)){
      marks++;
      if(gap>0){if(join)apart=true;else joins=true}
    }else{
      close();
      base=kept.length;
      marks=0;
    }
    const top=kept.length-1;
    kept.push(point);
    first.push(index);
    last.push(index);
    breaks.push((top<0?0:breaks[top]!)+(gap>MAX_SEPARATOR_GAP?1:0));
    previous=index;
  });
  close();
  return {text:kept.join(''),first,last,breaks,joins};
}
// A rule that rewrites fails closed when one message part holds more hits than this.
const MAX_REWRITE_MATCHES=10000;
const inOrder=(a:TextSpan,b:TextSpan)=>a.start-b.start||a.end-b.end;
function keywordSpans(text:string,c:KeywordConfig,built:ReturnType<typeof compiled>,limit:number,rewrites:boolean){
  // A term holds U+FFFD for an unpaired surrogate, so the text that is searched does too.
  const normalized=normalizeText(text),kind=c.caseSensitive?'nfkc':'folded',view=wellFormed(normalized[kind]),points=Array.from(view);
  const spans:TextSpan[]=[],seen=new Set<string>();
  held=0;
  // A capped rule with separators reports the hits that start first, whichever search finds them. It holds
  // at most twice its limit: `last` is the last of the hits that stay, and an occurrence behind it is
  // counted and not kept.
  const sorted=c.allowSeparators&&!rewrites;
  let last:TextSpan|undefined;
  // 0: not an occurrence. 1: a new occurrence. 2: an occurrence that is already reported.
  function accept(start:number,end:number,compact?:Compact):0|1|2 {
    if(compact){
      if(compact.breaks[end-1]!==compact.breaks[start])return 0;
      start=compact.first[start]!;
      end=compact.last[end-1]!+1;
    }
    if(c.wholeWord&&!boundary(points,start,end))return 0;
    // Two terms, or two hits inside one source character, can name the same source span.
    const span=normalized.toOriginalSpan({start,end},kind),key=`${span.start}:${span.end}`;
    if(seen.has(key))return 2;
    if(last&&inOrder(span,last)>0)return 1;
    seen.add(key);
    spans.push(span);
    held=Math.max(held,spans.length,seen.size);
    if(sorted&&spans.length>=limit*2){
      spans.sort(inOrder);
      spans.length=limit;
      last=spans[limit-1];
      seen.clear();
      for(const kept of spans)seen.add(`${kept.start}:${kept.end}`);
    }
    return 1;
  }
  function search(input:string,compact?:Compact){
    const aho=compact?built.compactAho:built.aho;
    if(aho&&sorted){
      // The matcher reports by end offset. Once `limit` hits are in, a hit that ends at least the longest
      // term later starts after all of them, and so does every hit behind it: the search ends there.
      let count=0,stop=Infinity;
      aho.search(input,1,match=>{
        if(match.end>=stop)return true;
        if(accept(match.start,match.end,compact)===1&&++count>=limit&&stop===Infinity)stop=match.end+aho.longest;
        return false;
      });
      return;
    }
    if(aho){aho.search(input,limit-spans.length,match=>accept(match.start,match.end,compact)===1);return}
    // One index serves every hit in this input: asking for it by the text again would look the text up
    // among the other long strings of this search each time.
    let index:ReturnType<typeof codePointIndex>|undefined;
    for(const term of compact?built.eligible:built.terms){
      // In a sorted search each term brings its own first `limit` hits.
      let at=0,count=sorted?0:spans.length;
      while(count<limit&&(at=input.indexOf(term,at))>=0){
        index??=codePointIndex(input);
        const found=accept(index.toCodePointOffset(at),index.toCodePointOffset(at+term.length),compact);
        if(found===1)count++;
        // A rewrite has to cover overlapping occurrences, and a rejected candidate can overlap a valid
        // one. Otherwise the search continues after the occurrence it found.
        at+=found&&!rewrites?Math.max(1,term.length):1;
      }
    }
  }
  search(view);
  if(c.allowSeparators){
    const plain=withoutSeparators(points,false,false);
    if(sorted||spans.length<limit)search(plain.text,plain);
    if(plain.joins&&(sorted||spans.length<limit)){
      const joined=withoutSeparators(points,true,!c.caseSensitive);
      if(joined.joins)search(joined.text,joined);
    }
    spans.sort(inOrder);
  }
  return spans;
}
export class KeywordDetector implements Detector {readonly id='builtin.keyword';readonly kind='keyword' as const;readonly stage=40;readonly supportedPasses=new Set(['preflight','postflight'] as const);readonly failureMode='closed' as const;readonly timeoutMs=25;async detect(context:GateContext){
  const started=performance.now(),matches:DetectorMatch[]=[];
  for(const rule of applicableRules(context,this.kind)){
    const c=config(rule),built=compiled(rule,c),rewrites=rule.action==='mask'||rule.action==='redact';
    // One extra accepted hit distinguishes a complete rewrite from an overflow.
    const limit=rewrites?MAX_REWRITE_MATCHES+1:c.maxMatches;
    for(const part of context.parts){
      const spans=keywordSpans(part.text,c,built,limit,rewrites),termCount=spans.length;
      for(const regex of built.regexes){
        if(spans.length>=limit)break;
        regex.lastIndex=0;
        for(const hit of part.text.matchAll(regex)){
          if(hit.index===undefined)continue;
          spans.push(cpSpan(part.text,hit.index,hit.index+hit[0].length));
          if(spans.length>=limit)break;
        }
      }
      if(rewrites&&spans.length>MAX_REWRITE_MATCHES)throw new Error('gate_keyword_match_limit');
      for(let i=0;i<spans.length&&i<limit;i++){
        matches.push(makeMatch({tenantId:context.subject.tenantId,detectorId:this.id,kind:this.kind,rule,partId:part.id,category:i<termCount?'blocked_term':'blocked_regex',confidence:'high',span:spans[i]!,text:part.text,label:'POLICY_TERM'}));
      }
    }
  }
  return {matches,elapsedUs:Math.round((performance.now()-started)*1000),cacheStatus:'not_applicable' as const,degraded:false,diagnostics:[]}
}
}
