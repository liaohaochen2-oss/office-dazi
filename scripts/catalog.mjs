import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {dateISO,decimal,str} from './core.mjs';
import {writeCsv} from './io.mjs';
import {cellUnit,readRows} from './platform.mjs';
import {rowStatus} from './row-status.mjs';

const roles={fin:'财务',hr:'人事',admin:'行政',sales:'销售',buy:'采购',shop:'电商',edu:'教师',pm:'项目管理',build:'工程',stock:'仓储'};
const types={'$':'非负金额（元）','+':'非负数','!':'日期','#':'非负整数','~':'时刻 HH:mm'};
const registry=new Map();
const split=s=>s.split(' ').filter(Boolean);
function add(id,title,description,spec,out,compute,opts={}){
  const role=roles[id.split('-')[0]];
  const items=split(spec);
  const fields=items.map(k=>types[k[0]]?k.slice(1):k);
  const formats=items.map(k=>types[k[0]]??'文本');
  const outputs=split(out);
  assert(role&&!registry.has(id),id+' 模板编号或岗位有误');
  const key=split(opts.key??''),by=opts.by;
  assert(key.every(k=>fields.includes(k))&&(!by||fields.includes(by)),id+' 字段有误');
  const info={id,role,title,description,fields,formats,outputs,key,by};
  registry.set(id,{info,items,compute,...opts});
}

// Decimal fields stay in integer hundredths until the display boundary.
function checked(n){
  if(!Number.isSafeInteger(n)||Math.abs(n)>=1e15)throw Error('数值超出精度范围');
  return n;
}
const val=n=>checked(n)/100;
const sum=(rows,key)=>rows.reduce((n,row)=>checked(n+row[key]),0);
function rounded(n,d){
  assert(d>0,'分母必须为正');
  const a=BigInt(n),b=BigInt(d);
  return checked(Number(((a<0n?-a:a)+b/2n)/b)*(n<0?-1:1));
}
const product=(a,b)=>val(rounded(BigInt(a)*BigInt(b),100));
const ratio=(a,b)=>b>0?val(rounded(BigInt(a)*10000n,b))+'%':'无基数';
const span=(from,to)=>(Date.parse(to)-Date.parse(from))/86400000;
const ok=(values,alert='')=>({values,alert});
const gap=(diff,label)=>ok([val(diff)],diff!==0?label:'');
function nonnegative(diff,msg){assert(diff>=0,msg);return diff;}
function choice(v,allowed){assert(allowed.includes(v),'应填写 '+allowed.join('、'));return v;}
function due(day,now){
  const left=span(now,day);
  return ok([left],left<0?'已过期':left<=30?'30 天内到期':'');
}
function quantity(summary,amount){
  return ok([summary,val(amount)]);
}
function punctual(from,to,limit=0){
  const delta=span(from,to);
  return ok([delta,Math.max(0,delta-limit)],delta>limit?'超期':'');
}

// Finance
add('fin-bank','银行流水对账','逐笔核对同表金额，差额按银行金额减账面金额计算。',
  '流水号 $账面金额 $银行金额','差额（元）',
  r=>gap(r.银行金额-r.账面金额,'金额不符'),{key:'流水号'});
add('fin-expense','报销超限检查','按每笔申报与票据及报销上限中的较小值比较，列出超出部分。',
  '报销单号 $申报金额 $票据金额 $报销上限','超出金额（元）',
  r=>{const extra=Math.max(0,r.申报金额-Math.min(r.票据金额,r.报销上限));return ok([val(extra)],extra?'核对票据与限额':'');},{key:'报销单号'});
add('fin-invoice','发票金额核验','复算不含税金额加税额，核对价税合计。按完整发票号码查重。',
  '发票号码 $不含税金额 $税额 $价税合计','复算合计（元） 填报减复算（元）',
  r=>{const v=r.不含税金额+r.税额;return ok([val(v),val(r.价税合计-v)],v!==r.价税合计?'价税合计不符':'');},{key:'发票号码'});
add('fin-ar','应收账龄','逐单计算未收金额和逾期天数。到期当天不算逾期，超收单独提示。',
  '应收单号 客户 !到期日 $应收金额 $已收金额','未收金额（元） 逾期天数',
  (r,now)=>{const due=r.应收金额-r.已收金额,late=due>0?Math.max(0,span(r.到期日,now)):0;
    return ok([val(Math.max(0,due)),late],due<0?'超收，核实冲抵':late?'逾期未收':'');},{key:'应收单号'});
add('fin-budget','预算执行','按科目计算预算余额与使用率。负余额表示超出预算。',
  '预算科目 $预算金额 $实际支出','预算余额（元） 使用率',
  r=>ok([val(r.预算金额-r.实际支出),ratio(r.实际支出,r.预算金额)],r.实际支出>r.预算金额?'超预算':''),{key:'预算科目'});

// HR
add('hr-time','考勤核对','应出勤天数减去实出勤及已核定请假天数。仅提示差额，需结合排班确认。',
  '工号 +应出勤天数 +实出勤天数 +请假天数','待解释天数',
  r=>gap(r.应出勤天数-r.实出勤天数-r.请假天数,'核实排班和请假'),{key:'工号'});
add('hr-probation','转正办理提醒','对仍在试用期的名单，标出计划转正日已过或未来 14 天内到期的人员。',
  '工号 姓名 !转正日期','距转正天数',
  (r,now)=>{const n=span(now,r.转正日期);return ok([n],n<0?'已到期，请核实办理状态':n<=14?'准备转正材料':'');},{key:'工号'});
add('hr-headcount','部门人数统计','员工状态填在职、试用或离职。在岗人数含试用人员。',
  '部门 工号 员工状态','在岗人数 其中试用人数 离职人数',
  rows=>{const states=rows.map(r=>choice(r.员工状态,['在职','试用','离职']));const n=states.filter(x=>x==='离职').length;
    return ok([states.length-n,states.filter(x=>x==='试用').length,n]);},{by:'部门',key:'工号'});
add('hr-leave','年假余额','逐人计算额度减已休天数。额度沿用公司核定值。',
  '工号 +年假额度 +已休年假','年假余额（天）',
  r=>ok([val(r.年假额度-r.已休年假)],r.年假额度<r.已休年假?'超出额度':''),{key:'工号'});
add('hr-onboard','入职资料缺件','每项填已交、未交或免交，按工号列出待补材料。',
  '工号 姓名 入职登记表 学历材料 照片','缺件数 待补清单',
  r=>{const missing=['入职登记表','学历材料','照片'].filter(k=>choice(r[k],['已交','未交','免交'])==='未交');
    return ok([missing.length,missing.join('、')],missing.length?'待补交':'');},{key:'工号'});

// Administration
add('admin-asset','资产归还登记','归还状态填已还或未还。列出未还资产的逾期天数。',
  '资产编号 领用人 !应还日期 归还状态','逾期天数',
  (r,now)=>{const days=choice(r.归还状态,['已还','未还'])==='未还'?Math.max(0,span(r.应还日期,now)):0;
    return ok([days],days?'联系领用人':'');},{key:'资产编号'});
add('admin-supply','办公用品领用','先计算每笔领用数量乘单价，再按部门汇总支出。',
  '部门 用品名称 #领用数量 $单价','领用总件数 支出（元）',
  rows=>quantity(sum(rows,'领用数量'),rows.reduce((n,r)=>checked(n+r.领用数量*r.单价),0)),{by:'部门'});
add('admin-contract','合同续签提醒','按合同到期日计算剩余天数，提前 30 天提醒。',
  '合同编号 对方单位 !到期日','剩余天数',
  (r,now)=>due(r.到期日,now),{key:'合同编号'});
add('admin-room','会议冲突检查','按会议室和日期检查日内时间重叠。首尾相接可用。时间格式为 HH:mm。',
  '会议室 !日期 ~开始时间 ~结束时间','时长（分）',
  r=>{assert(r.结束时间>r.开始时间,'结束时间须晚于开始时间');return ok([r.结束时间-r.开始时间]);},{rooms:true});
add('admin-trip','出差天数与预算','包含出发和返程当日。计算每份出差申请的日均预算。',
  '申请编号 !出发日期 !返程日期 $差旅预算','出差天数 日均预算（元）',
  r=>{const n=nonnegative(span(r.出发日期,r.返程日期),'返程早于出发')+1;
    return ok([n,val(rounded(r.差旅预算,n))]);},{key:'申请编号'});

// Sales
add('sales-rank','销售业绩排名','按销售员累计销售额，降序排列。并列时名次相同。',
  '销售员 $销售额','销售笔数 销售额合计（元）',
  rows=>quantity(rows.length,sum(rows,'销售额')),{by:'销售员',rank:1,counted:true});
add('sales-customers','客户复购分析','一个订单号一行，统计各客户订单数和客单价，标记本批内复购。',
  '客户 订单号 $销售额','订单数 客单价（元） 本批复购',
  rows=>ok([rows.length,val(rounded(sum(rows,'销售额'),rows.length)),rows.length>1?'是':'否']),{by:'客户',key:'订单号',counted:true});
add('sales-pay','销售回款率','按销售员累计应收及回款。以应收合计为分母，超收单列提醒。',
  '销售员 $应收金额 $回款金额','应收（元） 回款（元） 回款率',
  rows=>{const a=sum(rows,'应收金额'),b=sum(rows,'回款金额');return ok([val(a),val(b),ratio(b,a)],b>a?'核对超收':'');},{by:'销售员'});
add('sales-goal','销售目标达成','逐人对比完成金额和销售目标，列出未达金额及完成率。',
  '销售员 $销售目标 $完成金额','目标缺口（元） 完成率',
  r=>ok([val(Math.max(0,r.销售目标-r.完成金额)),ratio(r.完成金额,r.销售目标)],r.销售目标>r.完成金额?'尚未达标':''),{key:'销售员'});
add('sales-touch','客户跟进提醒','按各客户约定的间隔天数计算下次跟进时间，间隔为自然日。',
  '客户 销售员 !上次跟进日期 #跟进间隔天数','剩余天数',
  (r,now)=>{const left=span(now,r.上次跟进日期)+r.跟进间隔天数;
    assert(r.上次跟进日期<=now,'上次跟进日期晚于核查日');return ok([left],left<=0?'已到跟进时间':'');},{key:'客户'});

// Procurement
add('buy-quote','供应商比价','同物料同单位同口径，列出最低含税报价和所有并列供应商。',
  '物料编码 供应商 $含税单价','最低含税单价（元） 最低报价方 报价家数',
  rows=>{const min=rows.reduce((n,r)=>Math.min(n,r.含税单价),Infinity);
    return ok([val(min),rows.filter(r=>r.含税单价===min).map(r=>r.供应商).join('、'),rows.length],rows.length<2?'仅有一家报价':'');},{by:'物料编码',key:'物料编码 供应商',counted:true});
add('buy-arrival','到货时效','核对已收货订单，实际到货日减约定到货日。负值表示提前。',
  '采购单号 !约定到货日 !实际到货日','相差天数 延迟天数',
  r=>punctual(r.约定到货日,r.实际到货日),{key:'采购单号'});
add('buy-license','供应商资质到期','每家供应商每类资质一行，检查有效期，提前 30 天提醒。',
  '供应商 资质名称 !有效期至','剩余天数',
  (r,now)=>due(r.有效期至,now),{key:'供应商 资质名称'});
add('buy-quality','来料合格率','以各供应商送检件数为分母，累计合格和不合格件数。',
  '供应商 #送检数量 #合格数量','不合格件数 合格率',
  rows=>{const n=sum(rows,'送检数量'),k=sum(rows,'合格数量');return ok([n-k,ratio(k,n)],k<n?'存在不合格品':'');},
  {by:'供应商',validate:r=>assert(r.合格数量<=r.送检数量,'合格数量超过送检数量')});
add('buy-count','采购收货差异','每单一行，实收数量减订单数量，负数为少收。',
  '采购单号 +采购数量 +实收数量','收货差额',
  r=>gap(r.实收数量-r.采购数量,'数量不符'),{key:'采购单号'});

// E-commerce
add('shop-platform','多平台订单汇总','按平台汇总实付、退款和净收。不同平台的同号订单分别统计。',
  '平台 订单号 $实付金额 $退款金额','实付（元） 退款（元） 净收（元）',
  rows=>{const a=sum(rows,'实付金额'),b=sum(rows,'退款金额');return ok([val(a),val(b),val(a-b)],b>a?'退款高于实付':'');},{by:'平台',key:'平台 订单号'});
add('shop-refund','商品退款占比','按商品汇总，计算退款金额占实付金额的比例。',
  '商品 $实付金额 $退款金额','退款（元） 退款占比',
  rows=>{const a=sum(rows,'实付金额'),b=sum(rows,'退款金额');return ok([val(b),ratio(b,a)],b>a?'退款高于实付':'');},{by:'商品'});
add('shop-ship','发货超时','已发货订单按自然日算发货用时，当天发货为 0 天。',
  '订单号 !支付日期 !发货日期 #发货时限天数','发货用时（天） 超限天数',
  r=>{assert(r.发货日期>=r.支付日期,'发货早于支付');return punctual(r.支付日期,r.发货日期,r.发货时限天数);},{key:'订单号'});
add('shop-payout','平台结算核对','以扣费前应结金额减平台扣费复算应到账金额，差额按实际到账减应到账。',
  '订单号 $应结金额 $平台扣费 $到账金额','应到账（元） 差额（元）',
  r=>{const a=r.应结金额-r.平台扣费;return ok([val(a),val(r.到账金额-a)],a!==r.到账金额?'到账不符':'');},{key:'订单号'});
add('shop-convert','店铺成交转化','每店一行，访客与成交人数按同一期间去重后填写。',
  '店铺 #访客数 #成交人数','未成交人数 转化率',
  r=>ok([nonnegative(r.访客数-r.成交人数,'成交人数超过访客数'),ratio(r.成交人数,r.访客数)]),{key:'店铺'});

// Education
add('edu-subject','学科成绩概览','按科目统计平均分、最高分、最低分。缺考等非数值需要先核对。',
  '科目 学号 +得分','平均分 最高分 最低分',
  rows=>{let low=Infinity,high=-Infinity;for(const r of rows){low=Math.min(low,r.得分);high=Math.max(high,r.得分);}
    return ok([val(rounded(sum(rows,'得分'),rows.length)),val(high),val(low)]);},{by:'科目',key:'科目 学号'});
add('edu-rank','班内成绩排名','按班级分别计算总分排名，并列同分同名次。成绩限内部使用。',
  '班级 学号 +总分','班级人数 同分人数',
  r=>ok([val(r.总分)]),{partition:'班级',key:'班级 学号',rank:0});
add('edu-homework','作业收交','每次作业列齐应交学生。提交状态填已交、未交、补交或免交。',
  '作业名称 学号 提交状态','是否需要跟进',
  r=>choice(r.提交状态,['已交','未交','补交','免交'])==='未交'?ok(['是'],'核实是否补交'):ok(['否']),{key:'作业名称 学号'});
add('edu-progress','成绩变化','使用相同满分和科目，计算每位学生本次成绩与上次的分差。',
  '学号 +上次成绩 +本次成绩','分差 变化',
  r=>{const diff=r.本次成绩-r.上次成绩;return ok([val(diff),diff>0?'上升':diff<0?'下降':'持平']);},{key:'学号'});
add('edu-attendance','学生出勤率','按班级及学号核对计划课次和实到课次。缺勤原因另查。',
  '班级 学号 #计划课次 #实到课次','缺勤课次 出勤率',
  r=>{const n=nonnegative(r.计划课次-r.实到课次,'实到超过计划');
    return ok([n,ratio(r.实到课次,r.计划课次)],n?'核对未到记录':'');},{key:'班级 学号'});

// Project management
add('pm-due','任务逾期排查','任务状态填待处理、进行中、已完成或已取消。关闭项不催办。',
  '任务编号 负责人 !截止日期 任务状态','逾期天数',
  (r,now)=>{const state=choice(r.任务状态,['待处理','进行中','已完成','已取消']);
    const n=state==='进行中'||state==='待处理'?Math.max(0,span(r.截止日期,now)):0;
    return ok([n],n?'请确认进度':'');},{key:'任务编号'});
add('pm-progress','工作包进度','项目内各工作包采用相同计量单位，按已完成量合计除以工作量合计。',
  '项目 工作包 +工作量 +已完成量','剩余工作量 完成率',
  rows=>{const a=sum(rows,'工作量'),b=sum(rows,'已完成量');return ok([val(a-b),ratio(b,a)]);},
  {by:'项目',key:'项目 工作包',validate:r=>assert(r.已完成量<=r.工作量,'完成量超过工作量，请核实范围')});
add('pm-time','工时偏差','按负责人统计实际工时减预计工时，计算工时使用率。',
  '负责人 +预计工时 +实际工时','超出工时 工时使用率',
  rows=>{const a=sum(rows,'预计工时'),b=sum(rows,'实际工时');return ok([val(b-a),ratio(b,a)],b>a?'超出预计工时':'');},{by:'负责人'});
add('pm-milestone','里程碑偏差','按自然日对照预计日期与基准日期。负数为提前。',
  '项目 里程碑 !基准日期 !预计日期','预计偏移天数',
  r=>{const n=span(r.基准日期,r.预计日期);return ok([n],n>0?'存在延期计划':'');},{key:'项目 里程碑'});
add('pm-risk','风险优先级','发生可能性及影响程度均用 1 至 5 的整数，乘积达到 15 时优先复核。',
  '风险编号 #可能性等级 #影响等级','优先级得分',
  r=>{for(const k of [r.可能性等级,r.影响等级])assert(k>=1&&k<=5,'等级只允许 1 至 5');
    const n=r.可能性等级*r.影响等级;return ok([n],n>=15?'优先复核':'');},{key:'风险编号',rank:0});

// Construction
add('build-cost','工程量计价','按同单位工程量乘综合单价，逐项四舍五入至分。',
  '清单编号 +工程量 $综合单价','合价（元）',
  r=>ok([product(r.工程量,r.综合单价)]),{key:'清单编号'});
add('build-labor','施工人工时汇总','按班组记录出勤人数与每人当日工时，汇总各项目总人工时。',
  '项目 !施工日期 班组 #出勤人数 +人均工时','总人工时',
  rows=>ok([val(rows.reduce((n,r)=>checked(n+r.出勤人数*r.人均工时),0))]),
  {by:'项目',key:'项目 施工日期 班组',validate:r=>assert(r.人均工时<=2400,'当日工时超过 24 小时')});
add('build-material','材料用量偏差','按项目和材料对比实际、计划用量，计算超用量与偏差率。',
  '项目 材料名称 +计划用量 +实际用量','用量差 偏差率',
  r=>{const d=r.实际用量-r.计划用量;return ok([val(d),ratio(d,r.计划用量)],d>0?'超出计划':'');},{key:'项目 材料名称'});
add('build-change','工程变更台账','按项目汇总变更单的核增金额、核减金额和净变更额。',
  '项目 变更编号 $核增金额 $核减金额','核增（元） 核减（元） 净变更（元）',
  rows=>{const a=sum(rows,'核增金额'),b=sum(rows,'核减金额');return ok([val(a),val(b),val(a-b)]);},{by:'项目',key:'项目 变更编号'});
add('build-pay','进度款对照','比较累计产值和累计已付金额，展示实际支付占比，付款条件按合同另核。',
  '项目 $累计产值 $累计已付','产值减已付（元） 支付占比',
  r=>ok([val(r.累计产值-r.累计已付),ratio(r.累计已付,r.累计产值)],r.累计已付>r.累计产值?'核对预付款及结算范围':''),{key:'项目'});

// Warehousing
add('stock-low','安全库存预警','按仓库和 SKU 计算距安全库存的缺口，达到安全库存时不提示。',
  '仓库 SKU +现存数量 +安全库存','补至安全库存所需数量',
  r=>{const n=Math.max(0,r.安全库存-r.现存数量);return ok([val(n)],n?'库存不足':'');},{key:'仓库 SKU'});
add('stock-count','盘点差异','逐仓对比实盘与账面，正数为盘盈，负数为盘亏。',
  '仓库 SKU +账面数量 +实盘数量','盘点差异',
  r=>{const d=r.实盘数量-r.账面数量;return ok([val(d)],d<0?'盘亏':d>0?'盘盈':'');},{key:'仓库 SKU'});
add('stock-flow','出入库平衡','期初库存加入库减出库，逐仓核对期末库存。',
  '仓库 SKU +期初库存 +入库数量 +出库数量 +期末库存','推算库存 库存差额',
  r=>{const n=checked(r.期初库存+r.入库数量-r.出库数量);return ok([val(n),val(r.期末库存-n)],n!==r.期末库存?'核对出入库流水':'');},{key:'仓库 SKU'});
add('stock-expiry','库存批次效期','逐个 SKU 和批号检查效期，剩余 30 天内提醒。',
  'SKU 批号 !到期日','剩余天数',
  (r,now)=>due(r.到期日,now),{key:'SKU 批号'});
add('stock-age','库龄提醒','按批号计算入库以来的自然日，达到该批次预警天数即列出。',
  'SKU 批号 !入库日 #预警天数','库龄（天）',
  (r,now)=>{const n=nonnegative(span(r.入库日,now),'入库日晚于核查日');return ok([n],n>=r.预警天数?'达到库龄预警':'');},{key:'SKU 批号'});

export const templates=[...registry.values()].map(x=>({...x.info,ranked:x.rank!=null}));
const norm=v=>str(v).normalize('NFKC').replace(/\s+/g,'').toLowerCase();
function aliases(k,format){
  const a=[k];
  if(format===types.$)a.push(k+'（元）',k+'/元');
  if(k==='订单号')a.push('订单编号');
  if(k==='SKU')a.push('货号','商品编码');
  if(k==='工号')a.push('员工编号');
  if(k==='销售员')a.push('业务员','销售人员');
  return new Set(a.map(norm));
}
function mapping(template,headers){
  return template.fields.map((k,i)=>{
    const names=aliases(k,template.formats[i]);
    return headers.filter(h=>names.has(norm(h)));
  });
}
export function matchTemplates(headers){
  return templates.filter(t=>mapping(t,headers).every(list=>list.length===1)).map(t=>t.id);
}
const unitNames={percentage:'百分比',date:'日期',clock:'时刻',partial:'时长或不完整日期、未转换日期序号'};
const unitAdvice={
  '$':'请填写实际金额（元）','+':'请按该列要求填写实际数值','#':'请填写非负整数',
  '!':'请填写完整日期，例如 2026-12-31','~':'请填写日内时刻，例如 09:00'
};
function unitProblem(kind,unit,raw){
  if(!unit||kind==='!'&&unit==='date')return;
  if(kind==='~'&&unit==='clock'){
    if(typeof raw==='number'&&raw>=0&&raw<1)return;
    return '时刻含跨日数值，请核对后填写 HH:mm';
  }
  return '是'+unitNames[unit]+'，'+(unitAdvice[kind]??'请核实后填写原始文本或编号');
}
function parse(item,raw){
  const text=str(raw);
  assert(text,'未填写');
  switch(item[0]){
    case '!': {
      // Only the workbook reader knows the original date format and calendar.
      // Accept explicit YYYYMMDD, but never reinterpret a bare serial as 1900.
      const day=dateISO(text);
      assert(day,typeof raw==='number'?'日期无效，请核对原单元格的年月日格式，或填写 YYYY-MM-DD':'日期无效');
      return day;
    }
    case '~': {
      const m=text.match(/^(\d{1,2}):([0-5]\d)$/);
      if(m&&+m[1]<24)return +m[1]*60+ +m[2];
      if(typeof raw==='number'&&raw>=0&&raw<1){
        const minutes=Math.round(raw*1440);
        if(minutes<1440&&Math.abs(raw*1440-minutes)<1e-7)return minutes;
      }
      throw Error('需要日内时刻，例如 09:00');
    }
    case '#':assert(/^\d+$/.test(text),'需要非负整数');return checked(Number(text));
    case '+':case '$': {
      const n=decimal(raw,'元');
      assert(n!==null&&n>=0&&!(item[0]==='+'&&/^[¥￥]/.test(text)),'需要不超过两位小数的非负数');
      return n;
    }
    default:
      assert(!/^(合计|汇总|小计|总计)[:：]?$/.test(text),'疑似汇总行');
      return text;
  }
}
function display(kind,raw,value){
  if(kind==='!')return value;
  if(kind==='~'&&typeof raw==='number'){
    const two=n=>String(n).padStart(2,'0');
    return two(Math.floor(value/60))+':'+two(value%60);
  }
  return raw;
}
const groupBy=(rows,fn)=>{
  const map=new Map();
  for(const row of rows){
    const name=fn(row);
    if(!map.has(name))map.set(name,[]);
    map.get(name).push(row);
  }
  return map;
};
function conflicts(rows){
  const groups=groupBy(rows,x=>JSON.stringify([x.data.会议室,x.data.日期]));
  for(const list of groups.values()){
    let prev;
    for(const item of list.sort((a,b)=>a.data.开始时间-b.data.开始时间)){
      if(prev&&item.data.开始时间<prev.data.结束时间){
        prev.result.alert=item.result.alert='时间重叠';
      }
      if(!prev||prev.data.结束时间<item.data.结束时间)prev=item;
    }
  }
}
function rankByValue(set,column){
  set.sort((a,b)=>b.result.values[column]-a.result.values[column]);
  let rank=0;
  set.forEach((item,i)=>{
    if(!i||item.result.values[column]!==set[i-1].result.values[column])rank=i+1;
    item.rank=rank;
  });
}
function run(t,rows,now){
  const {info,items,compute}=t, {fields,key,by}=info;
  const candidates=mapping(info,Object.keys(rows[0]));
  const columns=candidates.map((names,i)=>{
    assert(names.length!==0,'未找到「'+fields[i]+'」列。所需表头为 '+fields.join('、')+'。');
    assert(names.length===1,'多个字段对应「'+fields[i]+'」列，请仅保留一个匹配的字段名');
    return names[0];
  });
  const mismatched=new Map();
  let unitReview=0;
  const parsed=rows.map((raw,i)=>{
    const errors=[],data={};
    const {excluded,held}=rowStatus(raw);
    let wrongUnit=false;
    for(const [j,k] of fields.entries()){
      // Unit evidence belongs to the source column, including aliases and
      // columns copied from lookup. Never let an invalid key enter a group.
      const field=columns[j],value=raw[field],unit=cellUnit(raw,field);
      const problem=unitProblem(items[j][0],unit,value);
      if(problem){
        errors.push('「'+k+'」'+problem);
        if(!excluded){
          wrongUnit=true;
          if(!mismatched.has(k))mismatched.set(k,new Set());
          mismatched.get(k).add(unitNames[unit]);
        }
        continue;
      }
      try{data[k]=parse(items[j],value);}catch(e){errors.push(k+' '+e.message);}
    }
    if(wrongUnit)unitReview++;
    if(excluded||held)errors.push('未通过来源审核（'+(excluded||held)+'）');
    if(!errors.length&&t.validate)try{t.validate(data);}catch(e){errors.push(e.message);}
    return {data,errors,raw,excluded,line:raw[Symbol.for('office-dazi.row')]??i+2};
  });
  // Keep excluded rows in the review file, but they must not affect keys,
  // ranks, or totals. Unresolved rows continue to hold their entire group.
  const eligible=parsed.filter(x=>!x.excluded);
  if(key.length){
    const complete=eligible.filter(x=>key.every(k=>x.data[k]!=null));
    for(const same of groupBy(complete,x=>JSON.stringify(key.map(k=>x.data[k]))).values()){
      if(same.length>1)for(const x of same)x.errors.push(key.join('、')+' 重复');
    }
  }
  const results=[],buckets=by||t.partition;
  const grouped=by?[by,...(t.counted?[]:['计入行数'])]:fields;
  const units=buckets?groupBy(eligible,x=>x.data[buckets]).values():eligible.map(x=>[x]);
  for(const group of units){
    try{
      if(group.some(x=>x.errors.length))throw Error('同组含异常行，整组暂缓');
      const set=by?[group[0]]:group;
      for(const item of set){
        item.result=compute(by?group.map(x=>x.data):item.data,now);
        if(!item.result.alert&&item.result.values.includes('无基数'))item.result.alert='分母为零';
      }
      if(t.rank!=null&&t.partition){
        rankByValue(set,t.rank);
        for(const ties of groupBy(set,item=>item.rank).values()){
          for(const x of ties)x.result.values=[set.length,ties.length];
        }
      }
      for(const item of set){
        const left=by?[item.data[by],...(t.counted?[]:[group.length])]:
          columns.map((c,i)=>display(items[i][0],item.raw[c],item.data[fields[i]]));
        results.push({left,item,lines:by?group.map(g=>g.line).join('、'):item.line});
      }
    }catch(e){
      for(const x of group)if(!x.errors.length)x.errors.push(e.message);
    }
  }
  if(t.rooms)conflicts(results.map(x=>x.item));
  if(t.rank!=null&&!t.partition){
    results.sort((a,b)=>b.item.result.values[t.rank]-a.item.result.values[t.rank]);
    let rank=0;
    results.forEach(({item},i)=>{
      if(!i||item.result.values[t.rank]!==results[i-1].item.result.values[t.rank])rank=i+1;
      item.rank=rank;
    });
  }
  const review=[['原行号','复核说明',...fields]];
  for(const x of parsed)if(x.errors.length)review.push([x.line,x.errors.join('、'),...columns.map(c=>x.raw[c])]);
  const output=[[...grouped,...info.outputs,...(t.rank!=null?['名次']:[]),'关注事项','原行号']];
  let alerts=0;
  for(const {item,left,lines} of results){
    const {values,alert}=item.result;
    if(alert)alerts++;
    output.push([...left,...values,...(t.rank!=null?[item.rank]:[]),alert,lines]);
  }
  const result={output,review,alerts};
  if(unitReview){
    const detail=[...mismatched].map(([field,kinds])=>'「'+field+'」含'+[...kinds].join('、')).join('，');
    const rates=[...mismatched.values()].some(kinds=>kinds.has(unitNames.percentage));
    result.unitReview=unitReview;
    result.unitNote=detail+'。共 '+unitReview+' 行单位不符，未计入结果。'+
      (buckets?'相关分组已暂缓。':'')+(rates?'待复核表保留原值，例如 12% 显示为 0.12。':'')+
      '请按待复核表中的原行号核实单位。';
  }
  return result;
}
export async function catalog(args=[]){
  if(!args.length)return templates;
  if(args.length===1&&Object.values(roles).includes(args[0]))return templates.filter(x=>x.role===args[0]);
  if(args.length===1&&registry.has(args[0]))return templates.find(x=>x.id===args[0]);
  const [id,source,dir,...other]=args,t=registry.get(id);
  assert(t,'未找到模板，请运行 catalog 查看模板编号');
  assert(source&&!source.startsWith('--')&&dir&&!dir.startsWith('--'),'用法 catalog 模板编号 输入表 新目录');
  const {values:o}=parseArgs({args:other,options:{sheet:{type:'string'},'as-of':{type:'string'},'dry-run':{type:'boolean'}}});
  const {info}=t,output=path.resolve(dir);
  const now=o['as-of']??new Intl.DateTimeFormat('sv-SE').format(new Date());
  assert(dateISO(now)===now,'--as-of 请填入有效日期 YYYY-MM-DD');
  const input=await readRows(source,o.sheet);
  assert(input.length,'没有可处理的明细，请检查是否只有表头');
  const {output:body,review,alerts,...units}=run(t,input,now);
  const total=input.length,accepted=total-review.length+1,rows=body.length-1;
  const summary='原表 '+total+' 行，计入 '+accepted+' 行，待复核 '+(total-accepted)+' 行。输出 '+rows+' 项，其中 '+alerts+' 项需要关注。';
  const result={id,role:info.role,title:info.title,output,total,accepted,review:total-accepted,rows,alerts,summary,dryRun:!!o['dry-run'],asOf:now,...units};
  if(result.dryRun)return {...result,preview:body.slice(0,6),issues:review.slice(0,6)};
  const explain=['# '+info.title,'',summary,'',info.description,'','核查日为 '+now+'。金额单位为元，计算出的百分比保留至多两位小数。',
    ...(result.unitNote?[result.unitNote]:[]),
    info.by?'按「'+info.by+'」汇总。若有无效行，所属组暂缓汇总。':'结果保留源行号，未通过审核的行列在待复核表中。',
    info.key.length?'唯一键是「'+info.key.join('、')+'」。重复键整组暂缓。':'',
    t.rank!=null?'排名只包含通过校验的记录，复核后名次可能变化。':'',
    alerts?'在输出结果中按「关注事项」筛选，逐项核对。':'',
    result.review?'存在未计入记录，请先检查待复核表，再使用结果。':'',
    '','## 输入要求','',...info.fields.map((k,i)=>'- '+k+'（'+info.formats[i]+'）'),
    '','模板编号为 '+id+'。输出结果、复核信息和原件均可能包含个人或业务信息，请控制分享范围。'];
  const parent=path.dirname(output);
  await fs.mkdir(parent,{recursive:true});
  const tmp=await fs.mkdtemp(path.join(parent,'.office-dazi-'));
  try{
    const save=(name,data)=>fs.writeFile(path.join(tmp,name),data,{mode:0o600,flag:'wx'});
    await save('输出结果.csv',writeCsv(body));
    await save('待复核.csv',writeCsv(review));
    await save('处理说明.md',explain.join('\n')+'\n');
    await fs.mkdir(output,{mode:0o700});
    for(const f of await fs.readdir(tmp))await fs.rename(path.join(tmp,f),path.join(output,f));
  }finally{await fs.rm(tmp,{force:true,recursive:true});}
  return result;
}
