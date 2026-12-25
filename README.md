# 办公搭子

让 Codex 把各部门交上来的表格合成一份可以核对的报表。适合每个月换一批文件、按同一套规则处理的工作。

> 用 $office-dazi 合并北京和成都的销售表，按订单号核对到账流水。允许分次收款，流水号重复先别算。帮我按门店拆表，出一份月报，保留流程方便下月重跑。

**[下载 v1.0.0](https://github.com/liaohaochen2-oss/office-dazi/releases/tag/v1.0.0)**　[字段与流程配置](references/workflows.md)　[模拟销售月报配置](examples/monthly.json)

## 快速上手

将发布包解压，目录名保持为 `office-dazi`。可以直接让 Codex 读取其中的 `SKILL.md`。需要自动发现时，将完整文件夹放在个人技能目录 `~/.agents/skills/`，或放在项目的 `.agents/skills/` 下，再打开新会话。也可以克隆到一个新目录。

```sh
git clone https://github.com/liaohaochen2-oss/office-dazi.git
cd office-dazi
node scripts/dazi.mjs demo outputs/演示
```

在 Codex 中也可以直接说「请用 $office-dazi 跑一遍自带销售月报示例，把每种异常解释给我」。只用示例文件，不需要提供公司数据。

### 运行环境

- **Excel 模式** 使用 Codex 附带的 Node.js 和 `@oai/artifact-tool`。代码包不包含该运行环境。默认查找 `~/.cache/codex-runtimes/codex-primary-runtime/dependencies/node`。可用 `DAZI_NODE_HOME` 指向含有 `node_modules/@oai/artifact-tool` 的运行目录。若已能从本项目导入该模块，也可直接用本机 Node.js。macOS/Linux 没有系统 node 时可用 `sh scripts/run.sh demo outputs/演示`。Windows 可用 PowerShell 调用 `node scripts/dazi.mjs`。
- **纯文本模式** 只需 Node.js 20 或以上，无需安装包、模型 API 或 Excel。运行 `node scripts/dazi.mjs demo outputs/文本演示 --csv`。支持 CSV、TSV 输入，输出 CSV、Markdown 和 JSON，此模式没有 Excel 图表。读取 XLSX 仍需上面的运行环境。
- 脚本在本地读写文件，不主动联网。使用 AI 客户端时，表头、路径或用户交给模型的内容仍受该客户端的数据设置影响。

## 验证示例

仓库内三份 CSV 都是模拟数据。示例对账后，主表的 12 行中有 5 行计入、5 行待复核、2 行排除。已核对销售额合计 53,600.50 元，成都 35,600.00 元，北京 18,000.50 元。

| 订单号 | 发生了什么 | 结果 |
|---|---|---|
| 0012 | 8,000.50 和 4,800.00 两笔合计等于订单金额 | 按一笔订单计入，保留单号前导零 |
| B-03 | 订单 3,000 元，到账 2,400 元 | 差 600 元，待复核 |
| X-01 | 两个门店用了相同单号 | 两行都待复核 |
| C-04 | 原订单未填金额 | 待复核，不补零 |
| C-05、C-06 | 一个仅在订单表，另一个仅在流水表 | 关联核对页逐项列出 |

## 常用命令

```sh
# 只查看表头、列名和来源
node scripts/dazi.mjs inspect examples/beijing.csv examples/chengdu.csv

# 按流程检查数据，不产生输出文件
node scripts/dazi.mjs run examples/monthly.json outputs/月报 examples/beijing.csv examples/chengdu.csv --right examples/payments.csv --dry-run

# 正式运行，选择未使用的输出目录
node scripts/dazi.mjs run examples/monthly.json outputs/月报 examples/beijing.csv examples/chengdu.csv --right examples/payments.csv

# 使用保存下来的规则，传入下一批表格
node scripts/dazi.mjs run outputs/月报/流程.json outputs/下期 下期销售.xlsx --right 下期回款.xlsx
```

不想做对账时，从 [通用合并](examples/clean.json) 开始。还可以使用 [按工号补列](examples/lookup.json) 或 [一对一对账](examples/compare.json)。休息日归入所在自然周，周一开始。单纯合并使用 `{"version":1}` 即可。

## 交付文件

- `办公搭子.xlsx` 里有带公式的概览和全部明细，按任务附上待复核、关联核对和右表明细。分组或时间点为 2 到 24 个时自动绘图。
- `报告.md` 汇总计入金额、排除和复核情况。`核验.json` 记录原始表头、单位和行数。`流程.json` 用于重跑。
- 按配置生成分表、重命名的原始副本或模板填报文件。拆表只包含已计入记录。原表保持不变，已有结果目录拒绝覆盖。

## 使用边界

适用于结构化明细表。不要直接使用扫描件、受密码保护文件、旧版 XLS、宏或复杂透视模型。每张表应有一个连续数据区，隐藏行也会读取。多层表头需指明层数。明细中的公式作为待核对文本处理，合计行不重复计算。请用文本保存工号等长标识符，已经被 Excel 截断的数字无法恢复。金额按人民币分计算，输入超出分的精度会标记复核。不同币种请分别处理。

变更数据请改源表后重跑。生成时的匹配状态、排名、复核清单和拆分结果是快照。算法不判断订单条款是否合理。先用 `--dry-run` 确认统计口径，避免把部分回款误当全部销售。大表按批处理，单个 Excel 工作表的有效区域限制在 500 万个单元格以内，实际容量取决于本机内存。

## 测试

```sh
npm test
# 包含 XLSX 写入、回读和模板填报的完整测试
DAZI_XLSX=1 npm test
```

在 PowerShell 中先运行 `$env:DAZI_XLSX="1"`，再运行 `npm test`。测试在临时目录中生成模拟数据，不会访问个人工作文件。
