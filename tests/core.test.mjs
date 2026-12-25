import test from 'node:test';
import assert from 'node:assert/strict';
import {run,dateISO,decimal,period,config} from '../scripts/core.mjs';
import {parseCsv,writeCsv,safeName} from '../scripts/io.mjs';

const sheet=(data,extra={})=>({data,start:1,source:'测试',...extra});
const single=(opts,data,extra)=>run({version:1,...opts},[sheet(data,extra)]);
const orders={version:1,money:{应收:{元:['价']},实收:{分:['款']}},join:{key:['号'],mode:'compare',left:'应收',right:'实收'},metric:'应收'};
const match=(a,b,opts={})=>run({...orders,join:{...orders.join,...opts}},[sheet([['号','价'],...a])],[sheet([['号','款','流水'],...b])]);

test('CSV 引号、嵌入换行、空字段和行号',()=>{
  const x=parseCsv('名,号\r\n"a,\nb",""""\r\n,008');
  assert.deepEqual(x.data,[['名','号'],['a,\nb','"'],['','008']]);
  assert.deepEqual(x.lines,[1,2,4]);
  assert.throws(()=>parseCsv('"未闭合'));
});
test('文本导出阻止公式执行',()=>{
  assert.match(writeCsv([['=A1','+1',-50]]),/"'=A1","'\+1","-50"/);
  assert(!/[\\/]/.test(safeName('../../资料')));
  assert.equal(safeName('CON'),'_CON');
});
test('分、元、万元转换无隐式舍入',()=>{
  assert.equal(decimal('￥1,234.56','元'),123456);
  assert.equal(decimal('-0.000001','万元'),-1);
  assert.equal(decimal('0.001','元'),null);
  assert.equal(decimal('2,00','元'),null);
  assert.equal(decimal('12.1','分'),null);
});
test('闰日、无效日期、跨年周和序列值',()=>{
  assert.equal(dateISO('2024年2月29日'),'2024-02-29');
  assert.equal(dateISO('20230229'),null);
  assert.equal(dateISO(25569),'1970-01-01');
  assert.equal(period('2026-01-01','week'),'2025-12-29');
  assert.equal(period('2026-01-01','day'),'2026-01-01');
});
test('多层表头、同义字段、多个来源和未映射列',()=>{
  const c={version:1,aliases:{工号:['职员/编号']},required:['工号']};
  const x=run(c,[sheet([['职员','','业绩'],['编号','姓名','件数'],['007','王',1]],{options:{header:1,depth:2}}),
    sheet([['工号','备注'],['008','新入职']])]);
  assert.deepEqual(x.names,['工号','职员/姓名','业绩/件数','备注']);
  assert.equal(x.rows[0].line,3);
});
test('汇总、空值、数值单号和零值分开',()=>{
  const o=single({ids:['编号'],metric:'金额',money:{金额:{元:['金额']}}},
    [['编号','金额'],['合计',1],['A',0],['B',null],[1,5]]);
  assert.deepEqual(o.stats,{accepted:1,review:2,skipped:1,total:0});
});
test('可识别重复表头和完全重复记录',()=>{
  const o=single({duplicates:'exact'},[['名','数'],['甲','2'],['名','数'],['甲 ','2'],['甲','3']]);
  assert.deepEqual(o.stats,{accepted:2,review:0,skipped:2,total:null});
});
test('重复组合键整组复核',()=>{
  const o=single({key:['店','键'],duplicates:'hold'},[['店','键'],['北','x'],['北','x'],['南','x']]);
  assert.equal(o.stats.accepted,1);
});
test('筛选和阈值、负数、周期及拆分',()=>{
  const o=single({filters:[{op:'ne',field:'店',value:'西'}],limits:{额:{max:10}},numbers:['额'],dates:['日'],date:'日',period:'week',metric:'额',group:'店',split:'店'},
    [['日','店','额'],['2026/1/1','北',8],['2026/1/2','北',-1],['2026/2/1','南',16],['2026/1/4','西',1]]);
  assert.equal(o.splits[0].total,7);
  assert.equal(o.periods[0].count,2);
  assert.equal(o.stats.review,1);
  assert.equal(o.stats.skipped,1);
});
test('不执行输入公式',()=>{
  const o=single({},[['A','B'],['X',2]],{fx:[[],['','=1+1']]});
  assert.equal(o.stats.review,1);
  assert.equal(o.rows[0].values.B,'=1+1');
});
test('一对一、差额符号和两侧漏单',()=>{
  const o=match([['1',5],['2',2],['3',2]],[['1',500],['2',300],['4',200]]);
  assert.deepEqual(o.matches.map(g=>g.match),['一致','金额不符','仅左表','仅右表']);
  assert.equal(o.matches[1].diff,-1);
});
test('分笔汇总、容差和重复流水',()=>{
  const two=[['x',100,'a'],['x',299,'b']];
  assert.equal(match([['x',4]],two).stats.total,null);
  assert.equal(match([['x',4]],two,{mode:'sum',tolerance:1}).stats.total,4);
  two[1][2]='a';
  assert.equal(match([['x',4]],two,{mode:'sum',transactionKey:['流水'],tolerance:1}).stats.total,null);
});
test('工号补列，右表重复不取首条',()=>{
  const o=run({version:1,join:{mode:'lookup',key:['工号'],fields:['部门']}},[sheet([['工号'],['01'],['01'],['02']])],
    [sheet([['工号','部门'],['01','法务'],['02','销售'],['02','运营']])]);
  assert.equal(o.rows[1].values.匹配_部门,'法务');
  assert.equal(o.stats.review,1);
});
test('错配置、字段歧义和未指定单位中止',()=>{
  assert.throws(()=>config({version:1,wrong:1}));
  assert.throws(()=>single({aliases:{号:['A','B']}},[['A','B'],[1,2]]));
  assert.throws(()=>single({money:{额:{元:['价']}},metric:'额'},[['额'],[23]]));
});
