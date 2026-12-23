export interface AhoMatch { readonly termId:number;readonly start:number;readonly end:number }
// `terms` are the terms that end at a node. `suffix` is the nearest node on its failure path where a term
// ends, so that the matcher walks from hit to hit instead of copying every shorter hit into every node.
interface Node { next:Map<string,number>;fail:number;terms:number[];suffix:number }
export class AhoCorasick {
  readonly #nodes:Node[]=[{next:new Map(),fail:0,terms:[],suffix:0}]; readonly #lengths:number[]=[];
  #longest=0;
  /** The length of the longest term in code points. */
  get longest():number {return this.#longest}
  constructor(terms:readonly string[]){
    const nodes=this.#nodes;
    terms.forEach((term,id)=>{
      const cps=Array.from(term);
      if(!cps.length)throw new Error('gate_empty_term');
      this.#lengths[id]=cps.length;
      if(cps.length>this.#longest)this.#longest=cps.length;
      let state=0;
      for(const cp of cps){
        let next=nodes[state]!.next.get(cp);
        if(next===undefined){next=nodes.length;nodes[state]!.next.set(cp,next);nodes.push({next:new Map(),fail:0,terms:[],suffix:0})}
        state=next;
      }
      nodes[state]!.terms.push(id);
    });
    const queue=[...nodes[0]!.next.values()];
    for(let head=0;head<queue.length;head++){
      const state=queue[head]!;
      for(const [cp,next] of nodes[state]!.next){
        queue.push(next);
        let failure=nodes[state]!.fail;
        while(failure&&!nodes[failure]!.next.has(cp))failure=nodes[failure]!.fail;
        const fail=nodes[failure]!.next.get(cp)??0;
        nodes[next]!.fail=fail;
        nodes[next]!.suffix=nodes[fail]!.terms.length?fail:nodes[fail]!.suffix;
      }
    }
  }
  /** Reports matches in the order of their ends, longer ones first, until `max` of them are accepted. */
  search(text:string,max=Number.MAX_SAFE_INTEGER,accept?:(match:AhoMatch)=>boolean):AhoMatch[]{
    const nodes=this.#nodes,result:AhoMatch[]=[];
    let state=0,end=0;
    for(const cp of Array.from(text)){
      while(state&&!nodes[state]!.next.has(cp))state=nodes[state]!.fail;
      state=nodes[state]!.next.get(cp)??0;
      end++;
      for(let at=state;at;at=nodes[at]!.suffix)for(const termId of nodes[at]!.terms){
        const match:AhoMatch={termId,start:end-this.#lengths[termId]!,end};
        if(!accept||accept(match)){result.push(match);if(result.length>=max)return result}
      }
    }
    return result;
  }
}
