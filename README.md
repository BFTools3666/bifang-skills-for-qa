# 毕方 QA 能力包 0.1.0

用于本地试跑和发布前并行复核。Node.js 22 或更新版本，标准库即可。无需 npm install、服务端、网络、全局安装或项目改造。包内三个历史案例只包含脱敏观察和摘要。没有附带应用、数据库、截图、真实账户或执行器。

## 第一次试用

解压后进入有 pack.json 的目录，保留隐藏的 .agents 文件夹。在 PowerShell 中运行以下命令。输出目录必须是新目录，父目录须已存在。

```powershell
node --test test/*.test.mjs
node scripts/demo.mjs --out "./qa-demo-$(Get-Date -Format yyyyMMdd-HHmmss)"
```

打开输出下面各目标的 decision.md。**演示成功只表示工具正确识别了四种预设情况。** 其中两份报告应该判失败。单独调用 evaluate 时，退出码分别对应每份报告的实际结论。

| 目录 | 输入 | 预期判定 | evaluate 退出码 |
| --- | --- | --- | --- |
| a-original | A 第二轮修复前 | 回执丢失重试重复写入，0/1 | 1 |
| a-fixed | A 第二轮本地修复 | 重试、冲突、独立新建通过，3/3 | 0 |
| b-original | B 第四轮原成品 | 有效数据四项通过，空备份失败，4/5 | 1 |
| tenant-partial | 合成十租户，首轮超时，重测四个 | 4/10，T05 至 T10 受阻 | 2 |

合成输入在 tenant-input。十份榜单共 200 名合成人员，含并列、零积分、采集和手工更正。仅在内存中校对样例数据，没有操作实际榜单或发出网络请求。回放的计数、退出码来自提取观察这一离线步骤。历史测试的进程状态、现场身份和完整环境需要原记录另证。

## 在新项目上使用

1. 将能力包与产品目录分开保存。交给本地 Codex [业务机任务单](业务机任务单.md) 及 [技能入口](.agents/skills/bifang-qa/SKILL.md)，指定项目路径、目标候选和授权的测试环境。
2. 在能力包根目录执行下列只读命令。盘点提供端、平台和测试入口线索。没有命令登记时仍需检查项目现有工具。预检只校验已提供的资源预算。
3. 按 [走查与执行](.agents/skills/bifang-qa/references/journeys.md) 冻结计划，在项目本身运行相应测试。按 [输入协议](.agents/skills/bifang-qa/references/input.md) 留存证据。正式验收需掌握候选实测身份和计划完整性。
4. 按目标运行 evaluate。可重复传入 --input，各目标单独出结论。回传前先看 decision.md，复核 return.md 的代号与披露范围。评估工具没有上传功能。

```text
node scripts/qa.mjs discover --root <项目根> --mode release
node scripts/qa.mjs preflight --input <动作预算.json>
node scripts/qa.mjs evaluate --input <批次目录> --out <新结果目录>
```

退出码 0 表示所测范围通过，1 表示必测失败，2 表示受阻或待定，3 表示工具或输入错误。成功的 discover 和 preflight 不能证明产品合格。组合评估时 1 优先于 2。生命周期、角色和交付物未进入计划的部分，不会被自动发现和补齐。

## 试点专用转换

仅当收到已有 A、B 驱动输出的相同结构时使用。把 JSON 留在测试机，不要把归档、业务资料、日志或程序放进能力包。转换只产生 replay。新版本若变更字段、文案或产品规则，先补对照测试、再调整适配器。缺数据时保留受阻，严禁改写历史证据冒充现场。

```text
node scripts/pilot.mjs --kind a --receipt <本次case.json> --out <新A批次>
node scripts/pilot.mjs --kind b --receipt <本次备份回执.json> --out <新B批次>
node scripts/qa.mjs evaluate --input <新A批次> --input <新B批次> --out <新报告目录>
```

A 绑定 Web 构建号和服务摘要。B 绑定输入安装包，快照内容及重启前未替换沿用本机断言。已核对的三个制品标为 dev，其他摘要标记 unverified。现场还要独立检查运行映像。此适配器不执行程序、查询数据库或自动提交新测试。

## 与 Harness 本地并行

将 bifang-skills-for-qa 目录放在单独的能力包父目录，以下命令从 Harness 根目录运行。保留现有发布检查和配置。

```text
node scripts/harness.mjs validate --packs-dir <能力包父目录>
node scripts/harness.mjs discover --packs-dir <能力包父目录> --query QA
node scripts/harness.mjs load --packs-dir <能力包父目录> --role tester --select qa.verify
```

此方式只验证本地发现和加载。未登记远端仓库，未接管 CI 发布。
