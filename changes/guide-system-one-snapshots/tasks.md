# Tasks

先在隔离副本复算预期，再用交付包验证读者能否安全更新其中一份快照。

## Readiness

- [x] 0.1 核对两类样本、设置来源、随包文件和现有查询命令，选定新旧对照字段。准备独立用户目录、`JR_HOME` 与合成数据。

## Implementation

- [x] 1.1 写清获准数据的整理、单位、日期和字段核对，补充未配置、文件缺失、JSON 错误和字段无效的分步诊断。
- [x] 1.2 写出两份快照分别试读、切换和回退的完整步骤，同步 README 导航、设置链接和两种制品的随包文件。补齐安装后定位方法及两条查询帮助。

## Verification

- [x] 2.1 在包外新目录只按随包说明走两轮；核对 `-1 → 131072 → 原窗口`、AA 版本及分项变化和恢复。检查未选快照、原件及日常设置始终未被改写。
- [x] 2.2 按[角色试用](../../docs/testing/strategy.md#角色试用)核对首次配置和失败恢复，区分独立完成和补充帮助。确认无网络、刷新或业务发送。
- [x] 2.3 按 [AI-Ready Docs](../../.agents/skills/ai-ready-docs/SKILL.md) 复审，运行 `bun run gate`、`bun run docs --project plugins/extensions/system-one` 并复核制品链接。按[知识交接](../../docs/records/README.md#交付前反查)保存试用范围与限制。

## 验收依据

Linux x86_64，Node 26.8.2、Bun 1.4.4，JR 0.3.0、System One 0.9.3。
源码验证在 WSL2，制品验证用 pnpm 11.9.0，内核为 `6f8563c`。快照演练隔离用户目录和 `JR_HOME`，只用合成数据。

### 从源码到随版入口

`2f99d64` 的指南用 `bun run just-run exec` 重放，目录和设置测试通过 16 项，无跳过：

```bash
node --test --test-isolation=none --test-concurrency=1 plugins/extensions/system-one/test/{catalog,settings}.test.ts
```

`feba8b1`：包外直接传 `examples/single.yaml`、`examples/match.yaml` 均失败。
按 `resourceRoot` 拼绝对路径后，普通检查返回 `mode: check`，两条匹配结果的 `upstreamQuestions` 都是 5。

`feba8b1`、`935dff8` 和 `48cfb56` 均用各自的 JR 构建目录做[离线消费](../../docs/testing/integrations.md#离线安装-system-one-消费项目)：
`node plugins/extensions/system-one/test/consumer.integration.ts "<JR 构建目录>"` 均退出 0。

在 `feba8b1` 和 `935dff8` 另核对完整安装包与独立命令：26 项资源逐字节一致，各 79 个本地链接、45 个锚点和 25 次示例引用可读。独立命令直接运行 `.mjs`，不依赖插件根清单。

`935dff8` 的正式制品另核对两项：

- 安装包、项目挂载和独立命令共查 12 次子命令帮助（`--help`、`--help=cli`）、6 次父帮助及 9 次 `show`。
  两条查询帮助各见对应设置和指南，两项 `docs.link` 均指向 README 的“选模型和协议”。
- 独立打包曾因 `types/src/plan.d.ts` 联合类型顺序不同被拦截；重新打包后与正式消费包的 SHA-512 一致，未放宽校验。不能据此断言每次打包都逐字节一致。

### 包外试读、切换和回退

`feba8b1` 和 `935dff8` 均在包外空目录按[随版指南](../../plugins/extensions/system-one/docs/snapshots.md#在空目录试读两份样本)分别走完两轮。
`935dff8` 的两种制品共 86 次查询与检查：64 次退出 0，22 次反例按预期退出 1。

| 观察点 | 实际结果 |
| --- | --- |
| 未配置 | 型号详情的两个网关均为 `null`，`system-one benchmarks` 返回空列表 |
| `system-one models baseten/bison-1` | vercel 窗口 `37 → -1 被拒 → 131072 → 37`，openrouter 始终 73。加 `--context 38` 后新版两条均入选，回退后只剩 openrouter |
| `system-one benchmarks aa example/unlisted` | `actualPercent` 拒绝字符串 `"80"`。版本、日期、分项从 `example / 2026-01-01 / 0` 变为 `example-2 / 2026-02-01 / 80` 再恢复 |
| AA 明细缺 `demo` | `system-one benchmarks aa` 仍能查汇总，查该型号的评测详情才报缺项 |
| 文件不存在或只含 `{` | 查询提示相同，按指南用 Node 读文件并解析，分别得到 `ENOENT` 和语法错误 |

单次试读失败后重查两份仍是旧值。只在模拟用户层或隔离会话切换。两次试用均用 `cmp` 确认未换项详情不变，用 SHA-256 核对原件和还原后的设置；无关的 `mediaRoot` 保持不变。

### 两次独立角色试用

两次各用新上下文，起点只有目标和独立安装 shell，未提供解法、预期值或上次记录。均只看随包资料，未求助，独立完成首次配置、出错修正、单份切换和回退。全程断网，未刷新或发送业务请求。

两次都从 `system-one --help` 取得应用项目路径（下称 `p`），自行查询依赖和入口：

```bash
global-jr deps --in "$p" system-one  # 首轮；第二轮用 jr deps system-one --in "$p"
global-jr show system-one --kind cli --from system-one --in "$p"
```

- `feba8b1`：首次卡在子命令帮助。`models` 只在窗口筛选处提到环境变量，`benchmarks` 未说明如何装入 AA。沿 `deps` 返回的 README 找回指南和设置说明。
- `935dff8`：首次困难是定位文件。帮助已给出 `docs/snapshots.md`，但空目录没有该文件，顶层目录也不可列出。
  用 `deps` 的 `documentation.entry` 和 `show` 的 `resourceRoot` 找回说明和样本。

**试后独立核对**：`9f1f582` 联验时核对首轮 `feba8b1` 的安装，`48cfb56` 联验时核对第二轮 `935dff8` 的安装。
两次均按各自试前封存清单核对通过，各 1221 个文件及链接完整，原始设置仍为空。首轮权限未变，第二轮基准摘要一致。

角色试用覆盖有 JR 的安装环境，不代表仅持独立命令也做过盲试。未验真实资料的准确性和时效、真实安装升级、外部业务或 Windows。

### 源码门禁与文档复审

`48cfb56` 与 `935dff8` 的 System One 目录一致，包含两条新帮助。在 `48cfb56` 运行：

```sh
bun run gate --scope installation --plugin extensions/mihomo --plugin extensions/system-one
bun run docs --project plugins/extensions/system-one
```

门禁 12 项通过，含 System One 的 11 个测试文件、完整类型与声明检查、Markdown 链接与锚点。未选 `relations`、`scheduling`，未报告逐例跳过数。
插件 4 页均可达，无篇幅提示。复审确认帮助和 README 提供入口，更新步骤由插件指南维护，设置来源与撤销规则可从指南查到。
