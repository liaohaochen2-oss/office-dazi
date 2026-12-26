// Only explicit processing fields are provenance. A business column called
// “状态” or “付款状态” must not silently remove records.
const str=value=>String(value??'').trim();

const statusField=k=>k==='处理状态'||k==='补列状态'||/^补列_补列状态(?:_\d+)?$/.test(k);
const excludedStates=new Set(['已筛除','已排除','已跳过','重复副本','重复表头','汇总行']);
const heldStates=new Set(['待复核','待确认','待核对','参考行']);

function classify(row,keys){
  let held='';
  for(const key of keys){
    const state=str(row[key]);
    if(excludedStates.has(state))return {excluded:state,held:''};
    if(heldStates.has(state)&&(!held||held==='参考行'))held=state;
  }
  return {excluded:'',held};
}
export function rowStatus(row){
  return classify(row,Object.keys(row).filter(statusField));
}
export function statusReader(header){
  const keys=[];
  header.forEach((name,i)=>{if(statusField(name))keys.push(i);});
  return cells=>classify(cells,keys);
}

// A plain CSV carries no Excel styles. The original lookup format requires
// its entire four-column trace. Clean exports sign each unit record instead,
// so an ordinary business column called 清洗_原单位 remains ordinary data.
const cleanMarker=/^清洗_原单位(?:_\d+)?$/;
const cleanRecord=/^\{[\s\S]*?"办公搭子"\s*:\s*"清洗(?:\/|\\\/)/;
function unitRecord(raw,clean){
  if(clean&&!raw.startsWith('{'))return;
  let fields;
  try{fields=JSON.parse(raw);}
  catch{
    if(clean&&!cleanRecord.test(raw))return;
    throw Error();
  }
  if(clean&&fields?.办公搭子!=='清洗/v1'){
    if(!Object.hasOwn(fields,'办公搭子'))return;
    if((typeof fields.办公搭子==='string'&&fields.办公搭子.startsWith('清洗/'))||cleanRecord.test(raw))throw Error();
    return;
  }
  if(!fields||Array.isArray(fields)||typeof fields!=='object')throw Error();
  const keys=Object.keys(fields);
  // JSON.parse normally lets a second key silently erase the first one.
  // Only a flat object with string arrays is valid, so count the separators
  // outside string literals, including when field names contain quotes.
  if(!keys.length||raw.replace(/"(?:\\.|[^"\\])*"/g,'').split(':').length!==keys.length+1)throw Error();
  if(clean)delete fields.办公搭子;
  return fields;
}

export function lookupUnits(tab,header,first=0){
  const trace=['补列状态','核对说明','主表行号','参照行号'];
  const markers=[],confirmed=new Set();
  header.forEach((name,j)=>{
    if(cleanMarker.test(name))markers.push([j,true]);
    if(j>=4&&/^补列_原单位(?:_\d+)?$/.test(name)&&trace.every((label,k)=>{
      const field=header[j-4+k];
      return field===label||field.replace(/_\d+$/,'')==='补列_'+label;
    })){
      markers.push([j,false]);
      confirmed.add(j);
    }
  });
  tab.unitMarkers=confirmed;
  if(!markers.length)return;
  const index=new Map(header.map((name,j)=>[name,j]));
  const rates=new Map(),times=new Map(),serials=new Map();
  const native=tab.isPercentage,partial=tab.isPartialUnit,serial=tab.dateSerialAt;
  const add=(map,i,col)=>{
    if(!map.has(i))map.set(i,new Set());
    map.get(i).add(col);
  };
  for(let i=first+1;i<tab.data.length;i++){
    const row=tab.data[i];
    for(const [j,clean] of markers){
      const raw=str(row[j]);
      if(!raw||raw===header[j]&&header.every((k,c)=>k===str(row[c])))continue;
      try{
        const fields=unitRecord(raw,clean);
        if(!fields)continue;
        confirmed.add(j);
        for(const [kind,names] of Object.entries(fields)){
          const epoch=clean&&/^日期序号(?:1900|1904)$/.test(kind)?kind.slice(-4):null;
          const rate=kind==='百分比';
          if((!rate&&!epoch&&kind!=='时间或局部日期')||!Array.isArray(names)||!names.length)throw Error();
          for(const name of names){
            const col=index.get(name);
            if(col===undefined||col===j)throw Error();
            if(rate){
              if(times.get(i)?.has(col)||partial?.(i,col)||tab.isTemporal?.(i,col))throw Error();
              if(!native?.(i,col))add(rates,i,col);
            }else{
              if(rates.get(i)?.has(col)||native?.(i,col))throw Error();
              add(times,i,col);
              if(epoch){
                const prior=serials.get(i)?.get(col)??serial?.(i,col);
                if(prior&&prior!==epoch)throw Error();
                if(!serials.has(i))serials.set(i,new Map());
                serials.get(i).set(col,epoch);
              }
            }
          }
        }
      }catch{
        const line=tab.lines?.[i]??(tab.start??1)+i;
        const reason=clean?'清洗单位记录损坏或与表头不符，请检查百分比、时间和日期序号，使用完整的清洗结果或从原表重新清洗':
          '补列单位记录与表头不符，请使用完整的补列结果，或从原表重新补列';
        throw Error('第 '+line+' 行的'+reason);
      }
    }
  }
  if(rates.size){
    const original=tab.rateColumns;
    tab.rateColumns=(after=-1)=>{
      const counts=new Map(original?.(after));
      for(const [i,cols] of rates)if(i>after)for(const j of cols)counts.set(j,(counts.get(j)||0)+1);
      return counts;
    };
    let count=tab.percentages||0;
    for(const cols of rates.values())count+=cols.size;
    tab.percentages=count;
    tab.isPercentage=(i,j)=>!!(rates.get(i)?.has(j)||native?.(i,j));
  }
  if(times.size)tab.isPartialUnit=(i,j)=>!!(times.get(i)?.has(j)||partial?.(i,j));
  if(serials.size)tab.dateSerialAt=(i,j)=>serials.get(i)?.get(j)??serial?.(i,j);
}
