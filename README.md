# 办公搭子 · V4.0

从原表和成品学习处理方法，换一批文件继续用。内置 Excel、Word、PPT、PDF 和中英文文字识别组件。无需安装 Codex、Office、Node.js 或 Python，日常办公和流程学习可离线运行。

[下载安装包](https://github.com/liaohaochen2-oss/office-dazi/releases/latest) · [工作台操作指南](references/desk.md) · [全部功能](references/guide.md)

## 安装与启动

请在发布页的 Assets 中选择对应的安装包。GitHub 的 Code 下载和 Source code 仅含源码。

| 电脑 | 选择 | 启动 |
| --- | --- | --- |
| Windows 10/11 64 位 | Windows-x64.exe | 安装到当前账户，双击桌面「办公搭子」 |
| Mac 搭载 Apple 芯片 | macOS-arm64.dmg | 将应用拖到「应用程序」，打开办公搭子 |
| Mac 搭载 Intel 芯片 | macOS-x64.dmg | 将应用拖到「应用程序」，打开办公搭子 |

首次启动会打开本机浏览器。请保留启动窗口，关闭它会停止服务和定时计划。安装包未使用商业证书签名或经 Apple 公证，系统可能提示验证发布者。请核对来源与发布页校验值并遵守设备管理策略。

- 将文件拖入收件箱，选工具和工作表，先预演再保存。可点「描述工作目标」获取操作建议。
- 默认工作区在 Windows 的 `%LOCALAPPDATA%\OfficeDazi\Workspace` 或 macOS 的 `~/Library/Application Support/OfficeDazi/Workspace`。可从页面右上角打开。升级前先暂停计划并备份。旧工作区不会自动迁移，请关闭服务后将其完整复制到新工作区并复核计划。
- **可选云端建议**　默认使用本地关键词匹配。切换到 DeepSeek、通义千问或 OpenAI 后，请填写已开通的模型 ID 和自己的 API Key，逐次确认发送。仅发送手填目标和工具说明，不自动上传文件。服务商可按账户计费，密钥不保存。建议需人工确认，模型不能直接执行任务。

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

## 从源码运行和安装 Skill

源码版需要 Node.js 20+ 和 Python 3.12。建议在独立环境执行 `python -m pip install -r requirements.txt`，通过 `DAZI_PYTHON` 指向该解释器。源码版转 PDF 需 LibreOffice 的 soffice，OCR 需 macOS Vision 配合编译工具或含中英文语言包的 Tesseract。运行 `npm run doctor` 检查组件，`npm start` 打开工作台，`node scripts/dazi.mjs --help` 查看命令。原生安装包由 [构建脚本](packaging/build.py) 生成，见[组件许可](THIRD-PARTY.md)。

可将包含 [SKILL.md](SKILL.md) 的整个目录命名为 `office-dazi`，放入兼容客户端的技能目录。Codex 用户可用 `~/.agents/skills/`，新会话使用 `$office-dazi` 调用。

## 环境与隐私

工作台只监听本机。工作区内的收件副本、规则库、索引和结果可能包含未加密的业务明细，请限制访问，只分享已核对的成品。外部 AI 客户端有各自的数据设置。宏学习仅解析受支持的源码，不执行 VBA。OCR、复杂版式和自动推断的业务口径都需要人工复核。
