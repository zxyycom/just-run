# 离线更新 System One 快照

模型参数和 AA 评测各用一份本机 JSON。首次使用先[试读合成样本](#在空目录试读两份样本)；已有数据时可直接[整理新版本](#从获准资料整理新版本)。保留旧文件，试读成功后只[切换一个路径](#切换日常路径与回退)。[试读失败时怎么查？](#试读失败时怎么查)

## 在空目录试读两份样本

准备 Node.js 24.18+。先按[交付方式定位示例](../README.md#找到随版示例)，记下 `resourceRoot`，即本版插件 README 和 `examples/` 所在目录的绝对路径。
若只有应用随附的 JR，用 `node "/应用根/start.mjs" jr` 代替 `global-jr` 查询，工作目录固定在应用的项目根。

[设置取值](settings.md#受信本机设置)可能执行动作。演练隔离用户主目录和 `JR_HOME`，只用固定路径。全程离线，不加 `--refresh`，不发送材料。

新开 Bash 会话，进入项目和分发包之外的全新空目录。将 `so` 设为刚记下的路径：

```bash
so='/absolute/path/to/readme-directory'
mkdir home jr-home
export HOME="$PWD/home" JR_HOME="$PWD/jr-home"
unset SYSTEM_ONE_MODELS_SNAPSHOT SYSTEM_ONE_AA_SNAPSHOT
node -p "require('node:os').homedir()"
```

确认输出是刚建的 `home` 再继续。Windows 上用 `USERPROFILE` 隔离用户主目录。切换 `JR_HOME` 后原短命令可能不可用，按制品选一种入口：

**完整插件包**（包根有 `jr.yaml`，已装依赖并保留 `@just-run/settings`）：用全局 JR 运行包内的 [offline 项目](../examples/offline/jr.yaml)。

安装器版 JR 可用以下函数。若用应用随附的 JR，请填入 `node "/应用根/start.mjs" jr check` 返回的 `entry`，因为 `start.mjs jr` 会重设 `JR_HOME`：

```bash
global-jr() { JR_INVOKED_AS=global-jr node "/安装根/just-run.min.mjs" "$@"; }
```

有了 `global-jr` 后定义演练命令：

```bash
system-one() { global-jr exec --in "$so/examples/offline" --from system-one -- system-one "$@"; }
```

**独立命令**：保留资源布局，直接用独立命令文件的绝对路径（`show --artifact` 的 `location.entry`）：

```bash
system-one() { node "/absolute/path/to/system-one.mjs" "$@"; }
```

### 记下未配置和旧版的结果

- `system-one models baseten/bison-1`：`gateways` 下两个协议均为 `null`。
- `system-one benchmarks`：`benchmarks: []`。此时指定 `benchmarks aa` 会提示配置路径。

把[模型参数](../examples/model-snapshot.json)和 [AA 评测](../examples/benchmark.json)复制为旧版。这些数值仅演示格式。

```bash
cp "$so/examples/model-snapshot.json" models-v1.json
cp "$so/examples/benchmark.json" aa-v1.json
export SYSTEM_ONE_MODELS_SNAPSHOT="$PWD/models-v1.json"
export SYSTEM_ONE_AA_SNAPSHOT="$PWD/aa-v1.json"
system-one models baseten/bison-1
system-one benchmarks aa example/unlisted
```

| 查询 | 旧版应见 |
| --- | --- |
| 型号详情 | `gateways.vercel.contextTokens` 为 37，输入价为 0；`openrouter` 窗口为 73，输入价为 `null` |
| AA 详情 | `version: example`，`asOf: 2026-01-01`，`tasks.demo.actualPercent` 为 0，两项权重均为 100 |

**两份样本的型号不同**。`example/unlisted` 的 `adapted: false` 表示仅供比较。只有型号完全相同才关联评测，所以 AA 加载成功后，`baseten/bison-1` 的 `aaDecisionIndex` 仍为 `null`。

## 只换模型参数

用编辑器将 `models-v1.json` 另存为 `models-bad.json`，只把 `baseten/bison-1` 的 `gateways.vercel.contextTokens` 从 `37` 改成 `-1`。
把变量写在命令前，只影响这一次试读：

```bash
SYSTEM_ONE_MODELS_SNAPSHOT="$PWD/models-bad.json" system-one models baseten/bison-1
```

应报“模型参数快照字段无效”，指向 `contextTokens`。重跑上面两条详情查询，仍是旧值。把坏副本另存为 `models-v2.json`，将 `-1` 改成 `131072`：

```bash
SYSTEM_ONE_MODELS_SNAPSHOT="$PWD/models-v2.json" system-one models baseten/bison-1
```

确认 `vercel` 窗口为 131072 后，在本会话切换，再回退。每次都查两份：

```bash
export SYSTEM_ONE_MODELS_SNAPSHOT="$PWD/models-v2.json"
system-one models baseten/bison-1
system-one benchmarks aa example/unlisted
export SYSTEM_ONE_MODELS_SNAPSHOT="$PWD/models-v1.json"
system-one models baseten/bison-1
system-one benchmarks aa example/unlisted
```

窗口应从 131072 恢复到 37，`openrouter` 仍为 73，AA 仍为 `example`、分项为 0。
回退后运行 `system-one models baseten/bison-1 --context 38`，应只剩 `openrouter`。

## 只换 AA 评测

保留两份旧版设置。将 `aa-v1.json` 另存为 `aa-bad.json`，改动以下三处：

- 顶层 `version` 改为 `"example-2"`。
- `snapshots[0].asOf` 改为 `"2026-02-01"`。
- `snapshots[0].models[0].tasks.demo.actualPercent` 故意填字符串 `"80"`，保留顶层 `tasks` 的权重。

```bash
SYSTEM_ONE_AA_SNAPSHOT="$PWD/aa-bad.json" system-one benchmarks aa example/unlisted
```

应报“AA 快照字段无效”，指向 `actualPercent`。不带临时覆盖重查两份，仍是旧值。将坏副本另存为 `aa-v2.json`，把 `"80"` 改成数字 `80`：

```bash
SYSTEM_ONE_AA_SNAPSHOT="$PWD/aa-v2.json" system-one benchmarks aa example/unlisted
```

确认版本、日期和分项都已变化，再切换和回退：

```bash
export SYSTEM_ONE_AA_SNAPSHOT="$PWD/aa-v2.json"
system-one benchmarks aa example/unlisted
system-one models baseten/bison-1
export SYSTEM_ONE_AA_SNAPSHOT="$PWD/aa-v1.json"
system-one benchmarks aa example/unlisted
system-one models baseten/bison-1
```

AA 应从 `example-2 / 2026-02-01 / 80` 恢复到 `example / 2026-01-01 / 0`。两项权重仍为 100，参数窗口始终是 37 和 73。关闭演练会话即可撤销会话设置。

## 从获准资料整理新版本

查询不会下载或更新数据。只摘录有权使用和保存的字段，在项目和包外按日期或版本新建 UTF-8 JSON。另写本机旁注，记下来源、版本、生效或报告日期、采集日期和换算依据。程序不核验来源和时效。

### 模型参数

1. 对照供应商规格和相应网关的价目表，核对型号版本、协议、适用档位和生效日。用 `system-one models` 对照[本地目录](../resources/models.json)的型号和 `formats`。快照只能补充已适配路线。
2. 按[参数样本](../examples/model-snapshot.json)在 `models` 下以完整型号为键，在 `gateways` 下按协议分别填值。每个协议的对象只放窗口和输入价。任一项未知可省略或填 `null`。
3. `contextTokens` 是上下文窗口的 token 数，须为正的安全整数。`inputUsdPerMillionTokens` 是每百万输入 token 的美元价，须为非负有限数。
   例如每千输入 token 0.002 美元换算为 2。只有明确免费时才填零价。

### AA 评测

对照有权使用的 AA 报告及同版计分说明，按[评测样本](../examples/benchmark.json)逐层填写。文字用非空字符串，分数、百分比、权重和毫秒数用有限数字。

- **口径**：`benchmark` 固定为 `"aa"`。核对 `title`、`version` 和 `metrics` 中各指标的含义。
- **权重**：在顶层 `tasks` 按分项 ID 写 `name`、`label`、`actualMetric` 及 `scoreWeightPercent`、`actualWeightPercent`。
- **批次**：每个 `snapshots` 元素写 `asOf`、`report` 和 `models` 数组。核对报告日期与标识。同一型号出现多次时，详情取文件中第一条，不按日期选最新。
- **型号**：逐行核对 `model`、`name`、`hostName`、`score`、`accuracyIndex`、`weightedLatencyMs` 和 `tasks`。`hostName`、`accuracyIndex` 和整组 `tasks` 可填 `null`，不要省略。
- **分项**：有明细时，按顶层每个 ID 填 `score` 和 `actualPercent`。报告另计非幻觉率时，对照 `nonHallucinationWeightPercent` 和 `nonHallucinationPercent`。

必填数据不全时先略过该条记录。自行核对单位、权重与总分，程序不重算。

## 切换日常路径与回退

1. 在[隔离会话](#在空目录试读两份样本)按上面的单次命令试读[参数](#只换模型参数)或 [AA](#只换-aa-评测)，另一份固定为已知可用的副本或保持未配置。换用自己的路径和型号。
   参数查各网关的值；AA 用 `system-one benchmarks aa` 找到型号，再查分项。**每条试读命令前都要指定候选路径。**
2. 试读通过并获准切换后，回到日常环境。按[设置来源](settings.md#受信本机设置)记下旧路径、原字段或未设置状态，保留旧文件。
   只改目标环境变量，或在用户文件 `~/.config/jr/settings/@just-run/system-one/settings.yaml` 中合并对应一项。文件不存在时先创建父目录和文件。

   | 更新目标 | 用户文件示例（换成自己的长期绝对路径，保留其他字段） |
   | --- | --- |
   | 模型参数 | `modelsSnapshot: '/data/snapshots/models-v2.json'` |
   | AA 评测 | `aaSnapshot: '/data/snapshots/aa-v2.json'` |

   要用文件值，先确认下层设置受信，再移除对应的环境覆盖，如 `unset SYSTEM_ONE_MODELS_SNAPSHOT`；设为空字符串会禁用该快照。
3. 查两份详情，未配置的一份对照[默认结果](#记下未配置和旧版的结果)。若不符，在原层还原该变量或字段；原来没有才撤销新增项。复查旧值，确认另一份结果不变。

## 试读失败时怎么查

- **无法读取设置**：先查两层设置文件和取值动作。即使有环境覆盖，设置文件语法错误仍可能阻止查询。
  完整包可用 `global-jr settings explain system-one --in "$so/examples/offline"` 查来源。有 `requests` 时，值是暂定的。
- **需要绝对路径**：改填本机文件的完整路径。
- **提示无法读取快照**：缺文件、无读取权限和 JSON 语法错误共用提示。用同一用户检查本次试读的实际路径。演练时可把 `file` 分别指向不存在的文件和只含 `{` 的新文件：

  ```bash
  file="$PWD/models-v2.json"
  node -e '
  try {
    JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    console.log("JSON OK")
  } catch (e) {
    console.error(e instanceof SyntaxError ? "JSON 语法错误" : e.code)
    process.exitCode = 1
  }' "$file"
  ```

  `ENOENT` 查文件名和父目录，`EACCES` 查读取权限。读到内容才解析 JSON。`JSON OK` 后仍须用对应详情命令查字段。
- **字段无效或缺少分项**：按报错位置核对层级、键名、数字和空值。AA 汇总能显示，不代表型号的 `tasks` 包含全部分项。
- **没看到预期值**：确认取到的是候选路径和正确型号。网关为 `null` 也可能是该路线缺记录。`models` 先筛本地能力和协议，有候选时才为型号详情或带 `--context` 的列表读参数。空列表不能证明文件有效。
- **型号详情报 AA 错误**：详情也会读 AA。先切回可用的 AA，或用 `system-one models --context 37` 单看样本的参数筛选结果。反过来，`benchmarks` 不读模型参数。
