# 实施前核对记录

基线为 Just Run `9f7e2f9`。这里记录实施前观察；新命令与交付行为见[验收场景](acceptance.md)。

## 实施入口复核

| 当前证据 | 对计划的影响 |
| --- | --- |
| [读取文档](../../../src/config.ts)调用[请求解析](../../../src/request.ts)，后者直接导入 YAML 库 | 提取格式解析插件，保留重复键等检查；仅接收结构化数据的入口应能省去解析依赖 |
| [模块绑定](../../../src/config.ts)校验默认函数；[普通函数示例](../../../examples/plugins/count.mjs)只收业务输入 | 沿用普通函数契约。项目清单新增具名导出选择，先解析函数名，再按模块路径加载 |
| [CLI](../../../src/cli.ts)直接解析参数；[构建脚本](../../../scripts/build.ts)按两个固定入口打包 | 源码首轮直接绑定本地插件。发行版的首条命令来自构建时的组合，不能依赖目标项目预先安装 |

用现有 `parseRequest` 读取[清单样例](manifests.md)的六段 YAML，具名函数路径保留了 `#` 后的导出名。用 Node 直接调用示例函数，`a=7、b=2` 的和为 9、差为 5。项目绑定、自构建和按入口裁剪由实施阶段验证。

## 回调预检对照

用[示例绑定](../../../examples/local.yaml)对 `video-a` 的 `/media/0/via` 调用[预检](../../../src/bindings.ts)。`$image-host-a` 传 `{}` 时原配置通过；仅在内存中把上传输入改为只接受字符串后，空对象在预检失败，字符串通过。[执行入口](../../../src/runtime.ts)会在 `ctx.call` 替换参数后再校验一次。

这说明现有预检按直接调用处理占位值。[回调验收](acceptance.md#声明与回调)单独覆盖调用时传参的情形。

## 构建与版本绑定

在 Node.js 24.20.0、Bun 1.4.0 下，从已恢复依赖的源码目录运行以下入口。

| 操作 | 观察结果 |
| --- | --- |
| `bun run build <空输出目录>` | 生成 `just-run.min.mjs` 和 `generate.mjs`。在隔离目录用 Node 运行 CLI 的 `--help`，退出码 0 |
| `node src/cli.ts preview --config examples/local.yaml count hello` | 动作为 `count`，输入为 `hello`；改用 `run` 得到 5 |
| 用 `readDocument` 读取[stamp 作者清单](manifests.md#作者清单)、两版发行描述与 A、B 清单 | A、B 的相对来源指向同一描述；两个模块的字节摘要均与样例一致 |
| 给 A、B 分别生成显式 `plugins` 配置，以 `marker.mark hello` 调用 | A 绑定第一版返回 `{"v":1,"value":"hello"}`，B 绑定第二版返回 `{"v":2,"value":"hello"}` |

最后一项由核对过程显式指定模块和版本，只证明现有加载器和执行入口能区分两份实现。按项目自动选版与安装恢复由任务 1.1、1.3 和 2.3 验证。

## 独立命令对照

mdpeek 0.1.0：在空目录按 UTF-8、LF 写入 `a.md` 和 `b.md`。内容分别是 `# A\n\n[Go](b.md)\n` 和 `# B\n\n[Home](a.md)\n`，其中 `\n` 表示换行。用 Node 直接调用独立制品：

| 参数 | 退出码 | 可核对结果 |
| --- | --- | --- |
| `a.md --links 1` | 0 | 带行号的三行正文，随后列出来自 `b.md` 第三行的 `Home` → `a.md` |
| `a.md --probe 1` | 0 | 两条 JSON 统计，深度 0、1 分别有 0、1 条链接 |
| `a.md --budget lines=1` | 1 | 正文超限诊断为 `lines=3 > 1` |

Decision 原生命令 `decision-records --version` 返回 0.2.8。其查询结果与错误按[原生适配场景](acceptance.md#原生适配)对照。
