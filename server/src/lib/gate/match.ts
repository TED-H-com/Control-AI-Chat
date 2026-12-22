import { randomUUID } from 'node:crypto';
import type { DetectorKind,DetectorMatch,GateConfidence,ResolvedRule,TextSpan } from './types.js';
import { fingerprint } from './fingerprint.js';import { safeExcerpt } from './excerpts.js';import { sliceCodePoints } from './normalize.js';
export function makeMatch(args:{tenantId:string;detectorId:string;kind:DetectorKind;rule:ResolvedRule;partId:string;category:string;confidence:GateConfidence;span:TextSpan|null;text:string;label:string;excerptSuffix?:string;metadata?:Readonly<Record<string,string|number|boolean|null>>}):DetectorMatch {const raw=args.span?sliceCodePoints(args.text,args.span):args.category;return {matchId:randomUUID(),detectorId:args.detectorId,detectorKind:args.kind,ruleId:args.rule.id,ruleRevision:args.rule.revision,partId:args.partId,category:args.category,action:args.rule.action,confidence:args.confidence,span:args.span,normalizedFingerprint:fingerprint(args.tenantId,raw),safeExcerpt:args.span?safeExcerpt(args.text,args.span,args.label,args.excerptSuffix):`[${args.label}]`,replacementLabel:args.label,metadata:args.metadata??{}}}
export function applicableRules(context:{pass:'preflight'|'postflight';policySnapshot:{rules:readonly ResolvedRule[]}},kind:DetectorKind):ResolvedRule[]{
  const out:ResolvedRule[]=[];
  const rules=context.policySnapshot.rules;
  for(let i=0;i<rules.length;i++){
    if(!(i in rules))continue;
    const rule=rules[i]!;
    if(rule.detectorKind===kind&&(rule.passMask==='both'||rule.passMask===context.pass))out.push(rule);
  }
  return out;
}
export function confidenceRank(value:GateConfidence):number{return value==='high'?3:value==='medium'?2:1}
