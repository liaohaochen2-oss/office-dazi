import { Workbook, SpreadsheetFile } from "@oai/artifact-tool";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

const rules = JSON.parse(await fs.readFile(process.env.DAZI_FIELDS, "utf8"));
const text = v => String(v ?? "").trim();
const label = v => text(v).normalize("NFKC").replace(/\s/g, "");
const literal = v => typeof v === "string" && v.startsWith("=") ? "'" + v : v;
const fresh = () => Workbook.create({defaultFont:"Helvetica Neue"});
async function readBook(file) {
  const bytes = await fs.readFile(file);
  return SpreadsheetFile.importXlsx(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
}
const sum = xs => xs.reduce((a,b) => a+b, 0);
const money = '#,##0.00;[Red](#,##0.00);0.00';

// 用十进制字符串换算到分，拒绝需要隐式舍入的值。
function cents(value, unit) {
  const s = text(value).replace(/^[￥¥]/, "");
  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s)) return null;
  const [whole, frac=""] = s.replace(/[,\-+]/g,"").split(".");
  const places = unit === "万元" ? 6 : 2;
  if (/[1-9]/.test(frac.slice(places))) return null;
  const n = Number(whole + frac.padEnd(places,"0").slice(0,places));
  return n < 1e15 ? (s.startsWith("-") ? -n : n) : null;
}

function locate(row) {
  const fields = {};
  row.forEach((v,i) => {
    for (const [key,names] of Object.entries(rules)) {
      if (!names.some(n => label(n) === label(v))) continue;
      const field = ["元","万元"].includes(key) ? "金额" : key;
      if (field in fields) throw Error("存在多个候选列，请核对 " + field);
      fields[field] = i;
      if (field === "金额") fields.unit = key;
    }
  });
  return ["订单号","分公司","金额"].every(k=>k in fields) ? fields : null;
}

async function extract(files, inspectOnly) {
  const rows = [], issues = [], sources = new Set();
  for (const file of files) {
    const name = path.basename(file);
    assert(/\.xlsx$/i.test(file) && !name.startsWith("~$"), "需要 .xlsx 明细文件");
    assert(!sources.has(name), "请先区分同名文件 " + name);
    sources.add(name);
    const wb = await readBook(file);
    await wb.inspect({kind:"sheet",include:"id,name",maxChars:500});
    let populated = false;
    for (const sheet of wb.worksheets.items) {
      const source = name + " / " + sheet.name;
      const used = sheet.getUsedRange();
      if (!used) continue;
      const data = used.values, fx = used.formulas;
      if (!data.some(r=>r.some(v=>text(v))) && !fx.some(r=>r.some(Boolean))) continue;
      populated = true;
      let fields, h;
      try {
        for (h=0; h<data.length && used.rowIndex+h<20; h++) {
          fields = locate(data[h]);
          if (fields) break;
        }
      } catch(e) { issues.push(source + " " + e.message); continue; }
      if (!fields) {
        const candidates = data.slice(0,20).map(r=>r.filter(v=>/[单号编金额元公司]/.test(text(v))).slice(0,10)).filter(r=>r.length);
        issues.push(source + " 未识别唯一的订单号、分公司、带单位金额列 " + JSON.stringify(candidates.slice(0,3)));
        continue;
      }
      const keys = ["订单号","分公司","金额"].map(k=>fields[k]);
      console.log(JSON.stringify({来源:source,表头行:used.rowIndex+h+1,匹配列:keys.map(k=>data[h][k]),单位:fields.unit}));
      if (inspectOnly) continue;
      const start = rows.length;
      for (let i=h+1; i<data.length; i++) {
        const r = data[i];
        if (!r.some(v=>text(v)) && !fx[i].some(Boolean)) continue;
        const [order,branch,raw] = keys.map(k=>fx[i][k] || r[k]);
        const id=text(order), company=text(branch), amount=cents(raw,fields.unit);
        const reasons=[];
        const subtotal = /^(合计|小计|总计)$/.test(id) || (!id && /^(合计|小计|总计)$/.test(company));
        if (!id) reasons.push("缺订单号");
        else if (typeof order !== "string") reasons.push("单号非文本");
        if (!company) reasons.push("缺分公司");
        else if (typeof branch!=="string") reasons.push("分公司非文本");
        if (amount===null) reasons.push("金额待核");
        if (keys.some(k=>fx[i][k])) reasons.push("含公式");
        rows.push({id,company,raw,amount,unit:fields.unit,reasons,subtotal,source,line:used.rowIndex+i+1});
      }
      if (rows.length===start) issues.push(source+" 没有数据行");
    }
    if (!populated) issues.push(name+" 为空");
  }
  if (issues.length) throw Error(issues.join("\n"));
  const count = new Map();
  for (const r of rows) if (!r.subtotal && r.id) count.set(r.id,(count.get(r.id)||0)+1);
  for (const r of rows) {
    if (count.get(r.id)>1) r.reasons.push("订单号重复");
    r.status = r.subtotal ? "汇总行" : r.reasons.length ? "待复核" : "已计入";
  }
  return rows;
}

function format(s, widths, end, head) {
  const all=s.getRangeByIndexes(0,0,end,widths.length);
  all.format.font={name:"Helvetica Neue",size:10,color:"#203D50"};
  all.format.rowHeight=22;
  all.format.verticalAlignment="center";
  widths.forEach((w,i)=>s.getCell(0,i).format.columnWidth=w);
  const bar=s.getRange(head);
  bar.format.fill="#DBEFED";
  bar.format.font.bold=true;
  bar.format.horizontalAlignment="center";
  bar.format.rowHeight=26;
}

function build(rows) {
  assert(rows.some(r=>!r.subtotal),"没有订单明细");
  assert(sum(rows.map(r=>Math.abs(r.amount||0)))<1e15,"金额超出本示例的精度范围");
  const wb=fresh(), s=wb.worksheets.add("分公司汇总"), d=wb.worksheets.add("订单核对");
  const n=rows.length+1;
  d.getRange("A1:I"+n).values=[
    ["订单号","分公司","原金额","原单位","换算金额（元）","处理状态","复核原因","来源文件及工作表","原行号"],
    ...rows.map(r=>[r.id,r.company||"（未填）",r.amount===null?text(r.raw):r.amount/(r.unit==="元"?100:1000000),
      r.unit,null,r.status,r.subtotal?"原表合计，不参与加总":r.reasons.join("、"),r.source,r.line].map(literal))];
  d.getRange("E2:E"+n).formulas=rows.map((r,i)=>[r.amount===null?'=""':
    `=IF(COUNT(C${i+2})=0,"",ROUND(C${i+2}*IF(D${i+2}="万元",10000,1),2))`]);
  const table=d.tables.add("A1:I"+n,true,"Orders");
  table.style="TableStyleLight1";
  table.showFilterButton=true;
  format(d,[19,20,19,12,21,16,44,38,13],n,"A1:I1");
  d.getRange("D2:D"+n).format.horizontalAlignment="center";
  d.getRange("F2:F"+n).format.horizontalAlignment="center";
  d.getRange("E2:E"+n).setNumberFormat(money);
  d.getRange("F2:F"+n).conditionalFormats.addCustom('=F2="待复核"',{fill:"#FFF0CC",font:{bold:true,color:"#864500"}});
  if (n>18) d.freezePanes.freezeRows(1);
  const branches=[...new Set(rows.filter(r=>!r.subtotal).map(r=>r.company||"（未填）"))];
  assert(!rows.some(r=>/[?*~]|^[=<>]/.test(r.company) || r.company==="（未填）"),"分公司含特殊匹配字符，请核对");
  const end=6+branches.length;
  s.showGridLines=false;
  format(s,[2,34,16,16,16,25],end+4,"B5:F5");
  s.getRange("B2").values=[["办公搭子销售汇总"]];
  s.getRange("B2").format.font={name:"Helvetica Neue",size:14,bold:true,color:"#12445C"};
  s.getRange("B2:F2").format.borders={bottom:{style:"thin",color:"#80AFAE"}};
  s.getRange("B3").values=[[s.name]];
  s.getRange("B5:F5").values=[["分公司","明细行数","已计入","待复核","已计入销售额（元）"]];
  const col=c=>`'订单核对'!$${c}$2:$${c}$${n}`;
  for(const [j,b] of branches.entries()) {
    const i=j+6, match="B"+i;
    const key=col("B")+","+match+","+col("F");
    s.getRange("B"+i).values=[[b]];
    s.getRange("C"+i+":F"+i).formulas=[[`=D${i}+E${i}`,`=COUNTIFS(${key},"已计入")`,`=COUNTIFS(${key},"待复核")`,
      `=IF(D${i}=0,"暂无",SUMIFS(${col("E")},${key},"已计入"))`]];
  }
  s.getRange("B"+end).values=[["合计"]];
  s.getRange("C"+end+":F"+end).formulas=[["C","D","E"].map(c=>`=SUM(${c}6:${c}${end-1})`).concat(`=IF(D${end}=0,"暂无",SUM(F6:F${end-1}))`)];
  s.getRange("F6:F"+end).setNumberFormat(money);
  s.getRange("C6:F"+end).format.horizontalAlignment="right";
  s.getRange("B"+end+":F"+end).format.fill="#E5F2F6";
  s.getRange("B"+end+":F"+end).format.font.bold=true;
  s.getRange("E6:E"+(end-1)).conditionalFormats.add("cellIs",{operator:"greaterThan",formula:0,format:{fill:"#FFF0CC",font:{bold:true,color:"#864500"}}});
  s.getRange("B"+(end+2)).values=[["原表汇总行数"]];
  s.getRange("C"+(end+2)).formulas=[[`=COUNTIF(${col("F")},"汇总行")`]];
  s.getRange("B"+(end+3)).values=[["销售额只含已计入订单。请在「订单核对」筛选待复核行，核对原表后重新生成。"]];
  return {wb,end};
}

// 用两份模拟工作簿走完整的导出、重新导入、统计流程。
async function demoFiles(dir) {
  const samples=[
    ["北京", [["订单编号","分公司","销售额（元）"],["0012","北京","12,800.50"],["A-02","北京",2200],["X-03","北京",3000],["合计",null,18000.50]]],
    ["成都", [["成都销售明细",null,null],[null,null,null],["订单金额(万元)","销售单号","所属分公司"],[1.25,"B-04","成都"],[0.3,"X-03","成都"],[null,"B-06","成都"],[0,"B-07","成都"]]]
  ];
  const files=[];
  for (const [city,values] of samples) {
    const book=fresh(), sheet=book.worksheets.add("销售");
    sheet.getRange("A1:C"+values.length).values=values;
    format(sheet,[24,20,20],values.length,city==="北京"?"A1:C1":"A3:C3");
    book.recalculate();
    const file=path.join(dir,city+".xlsx");
    await (await SpreadsheetFile.exportXlsx(book)).save(file);
    files.push(file);
  }
  return files;
}

async function verify(wb,rows,end,demo) {
  const s=wb.worksheets.getItemAt(0), d=wb.worksheets.getItemAt(1);
  assert.equal(s.name,"分公司汇总");
  assert.equal(d.name,"订单核对");
  const saved=d.getRange("A2:I"+(rows.length+1)).values;
  for (const [i,r] of rows.entries()) {
    const v=saved[i];
    assert.equal(text(v[0]).replace(/^'=/,"="),r.id,"单号变化");
    assert.equal(v[5],r.status);
    assert.equal(v[8],r.line);
    if (r.amount!==null) assert.equal(Math.round(v[4]*100),r.amount,"单位换算错误");
  }
  const report=s.getRange("B6:F"+end).values;
  for(const [j,[branch,total,ok,held,amount]] of report.entries()) {
    const set=rows.filter(r=>!r.subtotal && (j+6===end || (r.company||"（未填）")===branch));
    const accepted=set.filter(r=>r.status==="已计入");
    assert.deepEqual([total,ok,held],[set.length,accepted.length,set.length-accepted.length],"行数校验失败");
    if (ok) assert.equal(Math.round(amount*100),sum(accepted.map(r=>r.amount)),"汇总金额不符");
    else assert.equal(amount,"暂无");
  }
  const skipped=s.getRange("C"+(end+2)).values[0][0];
  assert.equal(report.at(-1)[1]+skipped,rows.length);
  if (demo) {
    assert.deepEqual(report.at(-1),["合计",7,4,3,27500.5]);
    assert.equal(saved[0][0],"0012");
    assert.equal(saved[4][4],12500);
    const audit=await wb.inspect({kind:"table",range:"分公司汇总!B5:F8",include:"values,formulas",tableMaxRows:5,tableMaxCols:6});
    console.log(audit.ndjson);
    console.log((await wb.inspect({kind:"match",searchTerm:"#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",options:{useRegex:true,maxResults:10}})).ndjson);
    if(process.env.DAZI_PREVIEW) {
      for (const [tab,range] of [[s,"A1:F12"],[d,"A1:I9"]]) {
        const img=await wb.render({sheetName:tab.name,range,scale:1,format:"png"});
        await fs.writeFile(path.join(process.env.DAZI_PREVIEW,tab.name+".png"),new Uint8Array(await img.arrayBuffer()),{flag:"wx"});
      }
    }
    d.getRange("C6").values=[[1.26]];
    wb.recalculate();
    assert.equal(s.getRange("F8").values[0][0],27600.5);
  }
  return {明细:report.at(-1)[1],已计入:report.at(-1)[2],待复核:report.at(-1)[3],汇总行:skipped,已计入元:report.at(-1)[4]};
}

async function main() {
  const [op,...args]=process.argv.slice(2);
  if (op==="inspect" && args.length) return extract(args,true);
  const [out,...input]=args, demo=op==="demo";
  assert(/\.xlsx$/i.test(out) && (demo && !input.length || op==="merge" && input.length),
    "用法：inspect 输入.xlsx … | merge 新结果.xlsx 输入.xlsx … | demo 演示.xlsx");
  const tmp=await fs.mkdtemp(path.join(path.dirname(out),".dazi-"));
  try {
    const rows=await extract(demo ? await demoFiles(tmp) : input,false);
    const {wb,end}=build(rows);
    wb.recalculate();
    const file=path.join(tmp,"output.xlsx");
    await (await SpreadsheetFile.exportXlsx(wb)).save(file);
    const saved=await readBook(file);
    const result=await verify(saved,rows,end,demo);
    await fs.copyFile(file,out,fs.constants.COPYFILE_EXCL);
    console.log(JSON.stringify({输出:out,...result}));
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}
main().catch(e=>{ console.error(e.code==="EEXIST"?"输出已存在，请更换文件名。":e.stack);process.exitCode=1; });
