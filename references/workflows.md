# 配置与复用

命令从技能根目录运行。路径含空格时加引号。支持 .xlsx、UTF-8 或 GB18030 编码的 .csv 和 .tsv。一个工作表一个连续数据区，最多三层表头。每个输入列表内文件名必须唯一。

```sh
node scripts/dazi.mjs inspect examples/beijing.csv examples/chengdu.csv
node scripts/dazi.mjs run examples/monthly.json 本期 results.xlsx --right payments.csv --dry-run
node scripts/dazi.mjs run examples/monthly.json 本期 results.xlsx --right payments.csv
node scripts/dazi.mjs run 本期/流程.json 下期 新表.xlsx --right 新流水.csv
```

## 选择起点

- 仅合并用 `{"version":1}`。清洗并按所有规范化字段去重见 [clean.json](../examples/clean.json)。所有列按名称对齐，未映射字段保留，空行忽略，字符串去首尾空白。首个非空值是合计、小计、总计、汇总的行以及重复表头保留在明细中，排除出统计。
- 按工号补充部门用 [lookup.json](../examples/lookup.json)。主表允许相同员工多行，右表每个键只可出现一次。补入列加「匹配_」前缀。
- 一对一应收核对用 [compare.json](../examples/compare.json)。允许多笔回款时用 [monthly.json](../examples/monthly.json)，这份示例同时演示归档、拆表、筛选、日期和统计。
- 按日、周或月统计营业额，可复制 monthly.json，去掉 join、rename、split 和回款映射，不传右表。只有通过所有规则的明细才会计入，启用对账后仅计入匹配成功的记录。
- 右表紧跟 --right，所有主表放在 --right 之前。--csv 生成 CSV 与文字报告，纯文本输入时只需 Node.js。--dry-run 不输出文件。--config 只用于 inspect，可在新一期检查表头。

## JSON 字段

| 字段 | 语义 |
|---|---|
| version、title | 固定整数 1，标题可选 |
| header、depth、sheets | 从 1 开始的表头行、层数和主表工作表名数组。自动查找前 30 行，复合列名用 / 相连，例如 业绩/实收。无标题的列用「未命名列N」。多层合并表头请指定起始行并预检。 |
| sources | 按完整文件名覆盖 header、depth、sheets，例如 `{"回款.xlsx":{"sheets":["到账"],"header":3}}`。右表默认所有非空表。 |
| aliases | 标准字段到原列名数组的映射，例如 `{"员工号":["工号","员工编号"]}`。映射时忽略全半角、大小写和空格，重复映射会停止。 |
| money | 每个金额字段指定单位和表头，例如 `{"销售额":{"元":["销售金额"],"万元":["销售（万元）"],"分":["销售分"]}}`。每个原表头必须标明单位映射，输出统一为元。数值精确到分，精度超限进入复核。 |
| required、ids、dates、numbers | 各为字段名数组。required 要求主表列存在且非空。ids 保持文本，数值型单号须人工确认。dates 解析公历中文、年优先日期或 Excel 1900 系统序号，按日忽略时间。numbers 为一般数值。 |
| key、duplicates | key 可为组合键数组。none 为默认，hold 将重号整组隔离，exact 仅将规范化后整行完全相同的后续副本排除。存在异常的行仍需复核。 |
| filters | 主表保留条件数组，各项都须满足。示例 `[{"field":"状态","op":"ne","value":"取消"}]`。支持 eq、ne、in、notIn、gte、lte。in 与 notIn 使用数组。金额用元，日期用 YYYY-MM-DD。 |
| limits | 超范围标为待复核，例如 `{"销售额":{"min":0,"max":500000}}`。只对已声明数值或金额设置，有退款时不要擅自排除负数。 |
| join | `{"mode":"lookup","key":["工号"],"fields":["部门"]}` 补列。对账使用 compare 或 sum，key 是两表匹配列数组，left 和 right 对应金额字段，tolerance 是容许差额的整数分，默认零。sum 汇总右表多笔回款，建议加 transactionKey 流水唯一键数组。差额为左减右。没有匹配键的行只在各自明细显示。 |
| group、metric | 分组列和一个数值指标，按合计降序。metric 可以单独使用。group 或 period 存在时必须指定 metric。 |
| date、period | date 为 dates 中的一列。period 取 day、week 或 month。周一为周首日，按实际有计入记录的期间输出。Excel 在 2 至 24 个分组或期间时带图，更多项目保留完整统计表。 |
| split | 按指定列把已计入记录拆为独立文件。文件名自动加序号。 |
| rename | 归档主表副本，保留扩展名。支持 {name}、{index}，例如 `"本月-{index}-{name}"`。副本包含所有原始内容。 |
| template | 指定工作表和单元格，如 `{"sheet":"首页","cells":{"B2":"title","C5":"total","C6":"accepted","C7":"review","C8":"skipped"}}`。命令追加 --template 模板.xlsx。只向明确指定的非公式格写入快照并另存。仅用可信的普通 XLSX 模板，复杂对象可能无法保真。 |

## 交付检查

检查核验.json 中的字段及单位、来源数、行数。报告.md 使用同一批数据。合并明细和右表明细保留来源，待复核是原行的副本，不能重复相加。重复键、缺键、金额不符和公式字段都保留给人工复核。日期序号、长数字原有精度、多个不同币种和统计口径需要用户确认。结果是本次输入的快照，直接改输出不会重新校验。避免把原始数据、归档副本或核验文件提交到 Git。
