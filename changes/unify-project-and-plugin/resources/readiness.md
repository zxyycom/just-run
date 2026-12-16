# 实施前基线

本页记录 Just Run `9f7e2f9` 的源码与对照结果。新行为见[验收场景](acceptance.md)。

## 源码入口

| 负责入口 | 已核对行为 |
| --- | --- |
| [CLI](../../../src/cli.ts)、[配置加载](../../../src/config.ts) | 本地 `preview` 和 `run` 要求 `--config`，加载器检查模块的默认函数 |
| [请求解析](../../../src/request.ts) | 直接导入 YAML 库，同时处理格式校验和请求展开 |
| [构建脚本](../../../scripts/build.ts) | 按两个固定入口分别打包 CLI 与 Generate |

## 样例与构建

环境为 Node.js 24.20.0、Bun 1.4.0，已恢复依赖与子模块。

| 操作 | 观察结果 |
| --- | --- |
| `node src/cli.ts preview --config examples/local.yaml count hello` | 动作为 `count`，输入为 `hello`；改用 `run` 得到 5 |
| 用 `parseRequest` 读取[清单样例](manifests.md)，用 Node 直接调用两个具名函数 | 六段 YAML 均可解析，保留 `#` 后的导出名。输入 7 和 2，和为 9、差为 5 |
| 用 `readDocument` 读取 `stamp` 清单、两版发行描述与使用方配置 | A、B 的相对来源指向同一描述，两个模块的字节摘要均与样例一致 |
| 分别显式配置 A、B 的 `marker.mark` 模块与版本，传入 `hello` | A 返回 `{"v":1,"value":"hello"}`，B 返回 `{"v":2,"value":"hello"}`。此处由测试指定版本 |
| `bun run build <空输出目录>` | 生成 `just-run.min.mjs` 和 `generate.mjs`。在隔离目录用 Node 运行 CLI 的 `--help`，退出码 0 |

## 回调预检对照

用[示例配置](../../../examples/local.yaml)检查 `video-a` 的 `/media/0/via`。向 `$image-host-a` 传 `{}`，原配置通过。只在内存中把上传输入改为字符串类型，空对象在[预检](../../../src/bindings.ts)失败，字符串通过。[执行入口](../../../src/runtime.ts)会在 `ctx.call` 替换参数后再校验一次。

## 独立命令对照

mdpeek 0.1.0：在空目录按 UTF-8、LF 写入 `a.md` 和 `b.md`。内容分别是 `# A\n\n[Go](b.md)\n` 和 `# B\n\n[Home](a.md)\n`，其中 `\n` 表示换行。用 Node 直接调用独立制品：

| 参数 | 退出码 | 可核对结果 |
| --- | --- | --- |
| `a.md --links 1` | 0 | 带行号的三行正文，随后列出来自 `b.md` 第三行的 `Home` → `a.md` |
| `a.md --probe 1` | 0 | 两条 JSON 统计，深度 0、1 分别有 0、1 条链接 |
| `a.md --budget lines=1` | 1 | 正文超限诊断为 `lines=3 > 1` |

Decision 原生命令 `decision-records --version` 返回 0.2.8。
