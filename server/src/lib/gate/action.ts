import type { DetectorMatch,GateAction } from './types.js';
export const GATE_ACTION_RANK:Readonly<Record<GateAction,number>>={allow:0,flag:10,redact:20,mask:25,warn:30,block:40,require_approval:50};
export function strongestAction(matches:readonly DetectorMatch[]):GateAction { let result:GateAction='allow'; for(const match of matches) if(GATE_ACTION_RANK[match.action]>GATE_ACTION_RANK[result]) result=match.action; return result }
export function deduplicateMatches(matches:readonly DetectorMatch[]):DetectorMatch[]{
  if(matches.length<=1)return 0 in matches?[matches[0]!]:[];
  const out:DetectorMatch[]=[];
  const seen=new Set<string>();
  for(let i=0;i<matches.length;i++){
    if(!(i in matches))continue;
    const match=matches[i]!;
    const key=match.span?`${match.ruleId}\0${match.partId}\0${match.span.start}:${match.span.end}\0${match.category}`:`${match.ruleId}\0${match.partId}\0none\0${match.category}`;
    if(!seen.has(key)){
      seen.add(key);
      out.push(match);
    }
  }
  return out;
}
