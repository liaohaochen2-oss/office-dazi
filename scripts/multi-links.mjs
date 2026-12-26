import {keyAt} from './multi-model.mjs';
import {dateField} from './replay.mjs';

const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[ _-]/g,'');
const dimension=c=>c.category||/平台|门店|仓库|批次|地区|区域|部门|规格|型号|工厂|班次|年份|月份|尺码|store|warehouse|region|batch/i.test(c.name);
function overlap(left,right,spend){
  const [small,large]=left.size<right.size?[left,right]:[right,left];
  spend(small.size);
  let matches=0;
  for(const value of small)if(large.has(value))matches++;
  return matches;
}
function edge(l,r,unique,foreign,via){
  const amounts=unique?[]:foreign.filter(c=>c.k!==r.k&&c.k!==via?.[1]&&c.numeric).map(c=>c.k);
  if(unique||amounts.length)return {left:l.k,right:r.k,mode:unique?'lookup':'sum',amounts,...(via?{via}:{})};
}

// Propose a pair only where each component has evidence and neither can
// identify the reference row by itself. Avoid inventing an extra condition
// such as SKU + price when SKU alone already identifies the product.
function candidates(parent,child,local,foreign,spend){
  const result=[],parts=[];
  for(const l of local)for(const r of foreign){
    if(r.set.has(''))continue;
    const same=norm(l.name)===norm(r.name),key=l.key||r.key;
    const date=dateField(l.name);
    if(date!==dateField(r.name))continue;
    const pairOnly=!same&&!key&&(!l.text||!r.text||l.sensitive||r.sensitive);
    if(pairOnly&&!date&&(!dimension(l)||!dimension(r)||l.sensitive||r.sensitive))continue;
    const common=overlap(l.set,r.set,spend);
    if(common<2&&!(common===1&&r.set.size===1&&(same||l.key&&r.key)))continue;
    if(!date&&!pairOnly&&(r.unique||l.unique&&(same||key)&&common===r.set.size)){
      const single=edge(l,r,r.unique,foreign);
      if(single)result.push(single);
    }
    if(!r.unique&&common>=2&&(key||date||l.text&&r.text||dimension(l)&&dimension(r)))parts.push({l,r,same,key});
  }
  // One identifier or two corresponding labels are required. A wide sheet
  // may have thousands of superficially interchangeable yes/no columns.
  const anchored=parts.filter(p=>p.key),named=parts.filter(p=>p.key||p.same);
  for(const {l,r,same,key} of parts){
    const companions=key?parts:same?named:anchored;
    spend(companions.length);
    for(const {l:a,r:b} of companions){
      if(l.k>=a.k||r.k===b.k)continue;
      spend(parent.rows.length+child.rows.length);
      const right=new Set(child.rows.map(row=>keyAt(row,r.index,b.index)));
      if(right.size<=Math.max(r.set.size,b.set.size))continue;
      const unique=right.size===child.rows.length;
      if(!unique&&(l.unique||a.unique))continue;
      const left=new Set(parent.rows.map(row=>keyAt(row,l.index,a.index)));
      if(!unique&&(left.has('')||left.size!==parent.rows.length))continue;
      const common=overlap(left,right,spend);
      if(common<2||!unique&&common!==right.size)continue;
      const pair=edge(l,r,unique,foreign,[a.k,b.k]);
      if(pair)result.push(pair);
    }
  }
  return result;
}

// Build the directed graph once. Assign one incoming link per non-root
// table instead of exploring every permutation of independent sibling joins.
export function joinTrees(sources,byTable,fields,spend){
  const incoming=byTable.map((foreign,t)=>byTable.flatMap((local,i)=>
    i===t?[]:candidates(sources[i],sources[t],local,foreign,spend)));
  const parent=j=>fields[j.left].table;
  function follows(previous,j){
    if(previous.mode==='sum')return false;
    // Chaining through a copy of the same key only restates a direct link.
    const alias=k=>k===previous.right||k===previous.via?.[1];
    return !alias(j.left)||!!j.via&&!alias(j.via[0]);
  }
  return function* trees(main){
    const children=byTable.map((_,t)=>t).filter(t=>t!==main);
    // Disconnected clusters can all have incoming edges without forming
    // a rooted tree. Reject these before exploring individual key choices.
    const reachable=new Set([main]);
    let before;
    do{
      before=reachable.size;
      for(const t of children)if(!reachable.has(t)&&incoming[t].some(j=>j.mode==='lookup'&&reachable.has(parent(j))))reachable.add(t);
    }while(before<reachable.size);
    if(children.some(t=>!reachable.has(t)&&!incoming[t].some(j=>reachable.has(parent(j)))))return;
    const order=children.slice().sort((a,b)=>incoming[a].length-incoming[b].length);
    const selected=[],outgoing=byTable.map(()=>[]);
    function* visit(i){
      if(i===order.length){
        // Stable, parent-first order. Siblings retain source order, including
        // across older plans which only supported joins from the main table.
        const joined=new Set([main]),tree=[];
        while(tree.length<order.length){
          const level=children.filter(t=>!joined.has(t)&&joined.has(parent(selected[t])));
          if(!level.length)return;
          for(const t of level){joined.add(t);tree.push(selected[t]);}
        }
        yield tree;
        return;
      }
      const child=order[i];
      for(const j of incoming[child]){
        spend(20);
        const from=parent(j);
        if(!reachable.has(from))continue;
        if(selected[from]&&!follows(selected[from],j)||outgoing[child].some(next=>!follows(j,next)))continue;
        let root=from;
        while(selected[root])root=parent(selected[root]);
        if(root===child)continue;
        selected[child]=j;
        outgoing[from].push(j);
        yield* visit(i+1);
        outgoing[from].pop();
        selected[child]=undefined;
      }
    }
    yield* visit(0);
  };
}
