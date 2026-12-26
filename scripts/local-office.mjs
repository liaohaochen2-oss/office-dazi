// Local Office bridge. Every job gets private pipes. No spreadsheet value is evaluated.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {pythonBin} from './platform.mjs';

export function officeIO(mode,data){
  return new Promise((resolve,reject)=>{
    const p=spawn(pythonBin(),['-I','-B','-X','utf8',fileURLToPath(new URL('./local_office.py',import.meta.url)),mode],{windowsHide:true});
    const timer=setTimeout(()=>p.kill(),300000).unref();
    p.once('close',()=>clearTimeout(timer));
    let size=0;
    const chunks=[],errors=[];
    p.stdout.on('data',x=>{if((size+=x.length)>768*1024*1024)p.kill();else chunks.push(x)});
    p.stderr.on('data',x=>errors.push(x));
    p.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e)});
    p.on('error',()=>reject(Error('找不到本地 Python 办公引擎，请完整安装桌面版。')));
    p.on('close',code=>{
      if(code!==0)return reject(Error(Buffer.concat(errors).toString().trim().slice(-1200)||'文件处理超时或超出内存限制，请分批处理'));
      resolve(Buffer.concat(chunks));
    });
    p.stdin.end(Buffer.isBuffer(data)?data:JSON.stringify(data));
  });
}
function cell(x){
  const m=/^([A-Z]+)([1-9]\d*)$/.exec(x);
  assert(m,'无效区域 '+x);
  return [+m[2]-1,[...m[1]].reduce((v,c)=>26*v+c.charCodeAt(0)-64,0)-1];
}
function addr(i,j){
  let name='';
  for(j++;j>0;j=Math.floor((j-1)/26))name=String.fromCharCode(65+(j-1)%26)+name;
  return name+(i+1);
}
class Range{
  constructor(s,i,j,h,w){
    assert(i>=0&&j>=0&&i+h<=1048576&&j+w<=16384&&w*h<=5000000,'Excel 区域超出限制');
    Object.assign(this,{s,rowIndex:i,columnIndex:j,rowCount:h,columnCount:w});
    this.address=addr(i,j)+((h>1||w>1)?':'+addr(i+h-1,j+w-1):'');
    this.conditionalFormats={
      add:(type,opts)=>s.spec.conditions.push([this.address,type,opts]),
      addCustom:(formula,format)=>s.spec.conditions.push([this.address,'formula',{formula,format}])
    };
  }
  get format(){
    if(!this.style){
      this.style={font:{}};
      if(this.s.input)this.style.numberFormat=this.s.input.formats[this.rowIndex+','+this.columnIndex]||'General';
      else this.s.spec.styles.push([this.rowIndex,this.columnIndex,this.rowCount,this.columnCount,this.style]);
    }
    return this.style;
  }
  setNumberFormat(code){this.format.numberFormat=code}
  merge(){this.s.spec.merges.push(this.address)}
  getCell(i,j){return this.s.getCell(this.rowIndex+i,this.columnIndex+j)}
  matrix(type){
    const src=this.s.spec[type];
    return Array.from({length:this.rowCount},(_,i)=>Array.from({length:this.columnCount},(_,j)=>src[this.rowIndex+i]?.[this.columnIndex+j]??null));
  }
  setMatrix(type,rows){
    for(const [i,row] of rows.entries()){
      const r=this.rowIndex+i,dest=this.s.spec[type][r]??=[];
      for(const [j,v] of row.entries()){
        dest[this.columnIndex+j]=v;
        if(this.s.input)this.s.spec.edits[addr(r,this.columnIndex+j)]=v;
      }
    }
  }
  set values(rows){this.setMatrix('values',rows)}
  get values(){return this.matrix('values')}
  set formulas(rows){this.setMatrix('formulas',rows)}
  get formulas(){return this.matrix('formulas')}
  set cached(rows){this.setMatrix('values',rows)}
}
class Sheet{
  constructor(name,input){
    this.name=name;this.input=input;
    const s=this.spec={name,values:[],formulas:[],styles:[],tables:[],conditions:[],charts:[],merges:[],edits:{}};
    this.freezePanes={freezeRows:v=>s.freezeR=v,freezeColumns:v=>s.freezeC=v};
    this.tables={add:(a,header,id)=>{const t={area:a.address||a,id};s.tables.push(t);return t}};
    this.charts={items:Array(input?.charts||0),add:(type,a)=>{
      const series=a.address?[{}]:[];
      const c={type,area:a.address,titleTextStyle:{},setPosition:(x,y)=>c.pos=[x,y],
        series:{items:series,add:title=>{const d={title};series.push(d);return d}}};
      s.charts.push(c);return c;
    }};
    if(input){
      for(const [i,j,v,f] of input.cells){
        (s.values[i]??=[])[j]=v;
        if(f)(s.formulas[i]??=[])[j]=f;
      }
      this.pivotTables={items:input.pivots.map(p=>{
        const area=this.getRange(p.ref);
        return {...p,toProto:()=>p.meta,layout:{...p.layout,getRange:()=>area,getDataBodyRange:()=>area.getCell(p.top,p.keys)}};
      })};
    }
  }
  set showGridLines(v){this.spec.grid=v}
  getCell(i,j){return new Range(this,i,j,1,1)}
  getRangeByIndexes(...a){return new Range(this,...a)}
  getRange(x){
    const [a,b=a]=x.split(':'),[i,j]=cell(a),[r,c]=cell(b);
    return new Range(this,i,j,r-i+1,c-j+1);
  }
  getUsedRange(valuesOnly=false){
    const box=valuesOnly?this.input.used:this.input.all;
    return box&&this.getRangeByIndexes(...box);
  }
}
export class Workbook{
  static create(){return new Workbook()}
  constructor(obj){
    const items=(obj?.sheets||[]).map(s=>new Sheet(s.name,s));
    this.worksheets={items,getItemAt:i=>items[i],getItem:name=>{
      const tab=items.find(x=>x.name===name);assert(tab,'找不到工作表 '+name);return tab;
    },add:name=>{const s=new Sheet(name);items.push(s);return s}};
    this.proto=obj?.proto;
  }
  toProto(){return this.proto}
  inspect(){return {ndjson:JSON.stringify(this.worksheets.items.map(s=>s.name))}}
}
export const SpreadsheetFile={
  async importXlsx(bytes){
    const data=Buffer.from(bytes);
    const b=new Workbook(JSON.parse(await officeIO('read',data)));
    b.original=data;return b;
  },
  async exportXlsx(book){
    const sheets=book.worksheets.items.map(s=>s.spec);
    const data=await officeIO('write',book.original?{original:book.original.toString('base64'),edits:sheets.map(s=>s.edits)}:{sheets,pivot:book.pivot});
    return {data,save:file=>fs.writeFile(file,data,{flag:'wx',mode:0o600})};
  }
};
