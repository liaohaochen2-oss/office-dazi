# 办公搭子 · V3.5.0

把同一批原表和最终成品交给办公搭子，先核对它推断出的处理步骤，再把流程用到新一批文件。可以在 Codex 中作为 Skill 使用，也可以直接打开本机工作台。

[下载正式版](https://github.com/liaohaochen2-oss/office-dazi/releases/download/v3.5.0/office-dazi-v3.5.0.zip) · [工作台操作指南](references/desk.md) · [全部功能](references/guide.md)

## 开始使用

1. 完整解压到可读写的文件夹。升级前请备份工作区、暂停定时计划，并将新版解压到新目录。
2. 准备 Node.js 20 或更高版本，也可使用 Codex 随附的运行环境。macOS 双击 `Start-Mac.command`，Windows 双击 `Start-Windows.cmd`，或在项目目录运行 `npm start`。保持启动窗口开启。
3. 在「工具箱 → 环境检查」查看本机可用的功能。将文件拖入收件箱，选择工具和工作表，预演后再保存。

**在 Codex 中安装**　将含有 [SKILL.md](SKILL.md) 的整个 `office-dazi` 文件夹放入 `~/.agents/skills/` 或项目的 `.agents/skills/`，新开会话后用 `$office-dazi` 调用。

**命令行**　在项目目录运行 `node scripts/dazi.mjs --help` 查看可用命令，运行 `npm run doctor` 检测环境。macOS 和 Linux 也可运行 `sh scripts/run.sh doctor`。

## 让它学习表格处理流程

- [单表学习](references/learning.md)　进入「规则学习 → 从样例学习」，选择原表与人工成品。核对去重、筛选、计算、排序和单元格差异，再决定是否启用候选版本。
- [多表学习](references/multi.md)　选择 2–6 张原表和目标成品，支持跨级关联、双列匹配、分笔合计和多列多指标透视。透视或参考宏时可仅用一张原表。
- [宏学习](references/macro.md)　可选 BAS 或带有可读源码的 XLSM。支持部分嵌套循环、条件分支和累加规则，仅静态解析，不执行 VBA。无法确认的写法需人工核对。
- **确认与复用**　点「先试学」，有多种解释时按业务口径选择。检查关联路径、统计范围、合计和待复核行。保存后点「用新表复用」。当期结果一致仍需用独立批次验证。

## 其他办公功能

| 工作 | 操作指南 |
| --- | --- |
| 表格整理 | [体检与脱敏](references/audit.md) · [清洗](references/clean.md) · [合并拆分](references/combine.md) · [合成 Excel](references/collect.md) |
| 核查数据 | [跨表补列](references/lookup.md) · [两期对比](references/diff.md) · [回款核对](references/reconcile.md) · [本地查数](references/library.md) |
| 日常办公 | [50 套岗位模板](references/catalog.md) · [归档与缺件核查](references/filing.md) · [文档处理](references/papers.md) · [任务台账](references/tasks.md) |
| 循环处理 | [经营分析](references/analysis.md) · [汇报与多步流程](references/office.md) · [规则修订与导出](references/evolve.md) |

## 环境与隐私

- 发布包不含运行环境。仅有 Node.js 时，可处理 CSV、TSV，使用支持文本输出的命令时可加 `--csv`。大部分 Excel 读写和 PPTX 生成需要 Codex 随附的 `@oai/artifact-tool`。可通过 `DAZI_NODE_HOME` 指定运行环境目录。
- 体检、脱敏和建库需要含 SQLite 的 Python 3.10+。文档功能的可选依赖见 [requirements.txt](requirements.txt)，可用 `DAZI_PYTHON` 指定解释器。转换 PDF 需要 LibreOffice。中文 OCR 需 macOS Vision 和命令行工具，或装有中英文语言包的 Tesseract。
- 工作台只监听本机，处理脚本不会主动上传资料。交给 AI 客户端的内容受该客户端的数据设置影响。收件副本、规则库、资料库和结果可能含未加密的业务明细，请限制访问，只分享已核对的成品。
