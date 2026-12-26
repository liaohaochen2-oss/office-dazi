import {loadArtifact} from './platform.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const clip=(s,n)=>[...s].length<=n?s:[...s].slice(0,n-1).join('')+'…';
const font='Helvetica Neue';
function box(page,name,text,left,top,width,height,size,color,bold=false){
  const item=page.shapes.add({name,geometry:'textbox',position:{left,top,width,height},fill:'none',line:{style:'solid',fill:'none',width:0}});
  item.text=text;
  item.text.style={fontSize:size+'pt',typeface:font,color,bold,verticalAlignment:'middle',insets:{left:0,top:0,bottom:0,right:0}};
}
function evidence(page,matrix,accent){
  const widths=matrix[0].length===3?[378,378,380]:matrix[0].length===4?[328,280,280,248]:[244,240,240,206,206];
  const height=Math.min(89,Math.floor(416/matrix.length));
  const table=page.tables.add({rows:matrix.length,columns:widths.length,left:72,top:188,width:1136,height:height*matrix.length,
    columnWidths:widths,values:matrix.map((r,i)=>r.map((v,j)=>!j||!i?clip(v,Math.floor(widths[j]/25)):v))});
  for(const [i,row] of matrix.entries()){
    for(let j=0;j<row.length;j++){
      const cell=table.getCell(i,j);
      cell.fill=!i?accent:i%2?'#EDF4F6':'#F8FAFB';
      const size=row[j].length>14&&j?14:17;
      cell.text.style={typeface:font,fontSize:size+'pt',bold:!i,color:i?'#142F42':'#FFFFFF',
        alignment:j?'right':'left',verticalAlignment:'middle'};
    }
  }
}
function notes(page,cue,b){
  const heading=run=>({runs:[{run,style:{bold:true}}]});
  const line=run=>({bulletCharacter:'•',runs:[{run}]});
  page.speakerNotes.text=[heading('Notes'),line(cue),{runs:[]},{runs:[]},heading('Sources'),
    line(b.source+'，按'+b.group+'汇总'+b.value+'。详见核对明细。')];
}
export async function slides(b,file){
  const {Presentation,PresentationFile,FileBlob}=await loadArtifact();
  const deck=Presentation.create({slideSize:{width:1280,height:720}});
  const accent=b.theme==='绿'?'#0B625D':'#154C73',dark='#0C293E',muted='#426174';
  const cover=deck.slides.add();
  cover.background.fill=accent;
  if(b.label)box(cover,'Period',b.label,80,145,1120,55,22,'#CCEBF1');
  box(cover,'Title',b.title,80,216,1120,210,46,'#FFFFFF',true);
  if(b.note)box(cover,'Review',b.unitReview?clip(b.note,124):b.note,80,475,1120,146,19,'#DBF6F1');
  notes(cover,b.unitReview?b.note:'先确认各期报送范围，再讨论变化。',b);
  const master=deck.masters.add('汇报正文');
  const layout=deck.layouts.add('经营分析');
  layout.setParentLayoutId(master.id);
  for(const [i,type,top,height,size] of [[0,'title',38,72,32],[1,'subtitle',113,52,17]]){
    const p=layout.placeholders.add({type,index:i,geometry:'textbox',position:{left:72,top,width:1136,height}});
    p.text.style={typeface:font,bold:!i,fontSize:size+'pt',color:i?muted:dark,insets:{left:0,top:0,right:0,bottom:0}};
  }
  const body=(title,subtitle,cue)=>{
    const page=deck.slides.add({layoutId:layout.id});
    page.background.fill='#FFFFFF';
    page.placeholders.getItem('title').text=clip(title,25);
    page.placeholders.getItem('subtitle').text=clip(subtitle,46).replace(/[。.]+$/,'');
    box(page,'Source','数据来自'+clip(b.source,72),72,655,1136,36,11,muted);
    notes(page,cue,b);
    return page;
  };
  const headline='本期'+clip(b.value,10)+(b.unitReview?'暂估 ':'合计 ')+b.amount;
  const metric=b.unitReview?body(headline.length<=25?headline:'各期已计入金额暂估',
    b.unitReview+' 行单位待核对，暂不展示整体变化与目标完成率',b.note):
    body(headline.length<=25?headline:'本期与历史数据对比',b.note||b.scope,'比较列分别显示环比、同比或目标完成率。');
  evidence(metric,b.comparison,accent);
  const ranking=body(b.ranking,b.lead,b.unitReview?b.detail:'空白比较项表示缺少数据或基数非正。完整分组见经营看板。');
  evidence(ranking,b.table,accent);
  const last=body('需要核对的事项',b.scope,'先核对报送范围，再回到明细查证差异，不依据汇总值推断原因。');
  const lines=b.highlights.length?b.highlights:[b.review];
  for(const [i,line] of lines.entries())box(last,'事项 '+(i+1),clip(line,39),72,188+i*84,1136,76,20,dark);
  if(b.highlights.length)box(last,'跟进',b.review,72,460,1136,164,18,accent,true);
  else if(b.span)box(last,'日期范围',b.span,72,302,1136,84,18,accent);
  const pptx=await PresentationFile.exportPptx(deck);
  await fs.writeFile(file,pptx.data,{flag:'wx',mode:0o600});
  const saved=await PresentationFile.importPptx(await FileBlob.load(file));
  assert(saved.slides.items.length===4&&[1,2].every(i=>saved.slides.items[i].tables.items.length===1),'演示文稿回读失败');
}
