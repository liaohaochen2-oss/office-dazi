// The assistant returns navigation suggestions only. No file access or job execution.
import assert from 'node:assert/strict';
const tasks=[
 ['apply-multi','复用多表流程',/复用|换月|复跑|下一批|新一批/],
 ['infer','多表学习',/多表学习|透视|跨级|VBA|宏|多指标|多表关联|成品.*推断/i],
 ['rules','单表学习',/成品|学习|学会|原表|流程推断/],
 ['mask','脱敏',/脱敏|隐藏|隐私|遮盖|打码/],
 ['check','体检',/体检|查重|异常|检查/],
 ['reconcile','回款核对',/回款|退款|分笔|对账|应收|到账/],
 ['diff','两期找变化',/两期|增删|变更|变化|差异|不同/],
 ['lookup','跨表补列',/补列|关联|匹配|vlookup|查找|补充.*列/i],
 ['collect','合成 Excel',/多工作表|合册|合成|多个页|转.*excel/i],
 ['combine','合并与拆分',/合并|拆分|分表|拆表|分成|汇总到/],
 ['clean','清洗',/去重|空格|日期格式|重复|清洗|规范/],
 ['report','经营汇报',/经营|月报|周报|日报|看板|汇报|ppt|环比|同比/i],
 ['convert','Word 转 PDF',/转.*pdf/i],
 ['fill','批量套 Word 模板',/套.*模板|批量填|生成合同/],
 ['extract','提取文字和待办',/提取|识别|扫描|ocr|纪要/i],
 ['tasks','任务台账',/任务|台账|待办|截止/],
 ['organize','归档和缺件',/归档|缺件|材料/],
 ['index','建立资料库',/建库|索引/],
 ['query','查数与检索',/检索|查数|搜索|最高|最低|多少|合计/],
 ['catalog','岗位模板',/岗位|考勤|工资|报销|库存|发票|预算|模板/],
 ['clock','定时计划',/定时|每天|每周|自动执行/],
 ['workflow','多步方案',/工作流|多步|断点/],
 ['inbox','智能收件箱',/收件箱|版本|分类/]
];
const hosts={deepseek:'https://api.deepseek.com/chat/completions',openai:'https://api.openai.com/v1/chat/completions',
  qwen:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'};
export async function suggest(q,send=fetch){
  const text=q.text;
  assert(typeof text==='string'&&text.trim()&&text.length<=2000,'请用 2000 字以内说明工作目标。');
  const matches=tasks.filter(t=>t[2].test(text)).map(t=>t[0]);
  if(q.provider==='local')return {ids:matches.length?matches.slice(0,4):['inbox','catalog'],
    note:matches.length?'按描述匹配了下列工具。打开后请选择文件，核对字段并预演。':'请补充文件类型和预期结果，也可先查看收件箱或岗位模板。'};
  assert(q.confirm===true&&Object.hasOwn(hosts,q.provider),'请确认本次联网请求。');
  assert(typeof q.key==='string'&&/^[\x21-\x7e]{5,512}$/.test(q.key)&&typeof q.model==='string'&&/^[\w.:-]{1,120}$/.test(q.model),'请检查模型名称和 API Key。');
  let url=hosts[q.provider];
  if(q.provider==='qwen'&&q.workspace){
    assert(/^[a-z0-9-]{1,64}$/.test(q.workspace),'请检查北京地域的工作空间 ID。');
    url='https://'+q.workspace+'.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions';
  }
  const prompt='你是办公搭子的操作指南。根据工作目标，简短说明处理顺序及需要核对的问题。只输出 JSON 对象，note 是中文说明，ids 是按顺序使用的工具编号数组。没有读取文件或执行任何操作。工具清单 '+tasks.map(([id,name])=>id+' '+name).join('，');
  let response;
  try{
    response=await send(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+q.key,'Content-Type':'application/json'},
      body:JSON.stringify({model:q.model,messages:[{role:'system',content:prompt},{role:'user',content:text}],max_tokens:1200})});
  }catch{throw Error('模型服务连接失败或超时，可切回本机匹配。')}
  assert(response.ok,'模型服务返回 '+response.status+'，请核对模型名、密钥、地区和额度。');
  let answer;
  try{
    const msg=(await response.json()).choices[0].message.content;
    answer=JSON.parse(msg.slice(msg.indexOf('{'),msg.lastIndexOf('}')+1));
  }catch{throw Error('模型未返回可识别的操作建议，请换用本机匹配或重试。')}
  const ids=[...new Set(Array.isArray(answer?.ids)?answer.ids:[])].filter(id=>tasks.some(t=>t[0]===id)).slice(0,5);
  return {note:typeof answer?.note==='string'?answer.note.slice(0,1200):'请确认工具和统计口径。',ids:ids.length?ids:matches.slice(0,4)};
}
