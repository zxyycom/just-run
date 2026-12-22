# Generate：安装和接入渠道

[Generate](jr.yaml) 导出同名命令和动作。下表使用[离线渠道](../../examples/generate/offline.mjs)的 `demo` 站点和 `echo` 模型。已启用 Generate，选[安装版](#从安装版试跑)；手里有 JR 源码和构建依赖，选[源码版](#从源码试跑)。两条路径都只在本机生成文本。换渠道时先用 `profiles` 查可用组合。

| 入口 | 请求文件内容 | 怎样取结果 |
| --- | --- | --- |
| 命令 `generate submit` | `run: {$demo: {model: echo, prompt: hello}}` | `$demo` 已选站点，输入不能再写 `profile`。[按回执路径读文件](#按命令回执取件) |
| [项目动作](#在使用方项目中试用别名) | `run: {$media.generate: {profile: demo, model: echo, prompt: sample}}` | `media` 是项目依赖别名。[按摘要读本机文件](#按动作摘要取件) |
| [托管动作](#托管生成) | `run: {$shot: {profile: demo, model: echo, prompt: hello}}` | `shot` 是服务绑定的动作名。[查原批次并下载](#按托管回执取件) |

| 渠道何时确定 | 选用方式 |
| --- | --- |
| 启动命令或服务时 | 安装本项目，由运行进程[指定渠道模块](#运行时指定渠道) |
| 发布项目时 | [随项目安装渠道](#随项目安装渠道)，让命令和动作共用同一版渠道 |

## 从安装版试跑

已全局启用 Generate 时，新开 PowerShell 7.4+ 会话。在安装目录找到随包的 `offline.mjs`，切到新临时目录，后续命令只用这个模拟渠道。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$package = global-jr project info generate | ConvertFrom-Json
$env:JR_GENERATE_PROVIDER = (Resolve-Path -LiteralPath (Join-Path $package.directory offline.mjs)).Path
$lab = [IO.Directory]::CreateTempSubdirectory('generate-').FullName
Set-Location -LiteralPath $lab
global-jr generate profiles
'run: {$demo: {model: echo, prompt: hello}}' | Set-Content demo.yaml
global-jr generate preview demo.yaml
global-jr generate submit demo.yaml --output trial
$receipt = global-jr generate status trial/receipt.json | ConvertFrom-Json
```

`profiles` 应列出 `demo` 站点的 `echo` 模型。接下来[按命令回执取件](#按命令回执取件)。接入自己的渠道见[运行时指定渠道](#运行时指定渠道)。

## 从源码试跑

已按[仓库说明](../../docs/development/guide.md#从本仓运行)准备依赖和 Bun 时，在仓库根运行 [`node workflows/generate-project.ts`](../../workflows/generate-project.ts) 可自动验证离线交付。

手动试跑时，在仓库根新开 PowerShell 7.4+ 会话。下例构建 Generate 并发布到临时 `JR_HOME` 的本地源，从安装结果加载模拟渠道。若已构建 JR，可将 `src/cli.ts` 换成 `dist/just-run.min.mjs`。本会话用 `node $jr` 调用 `global-jr`。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$jr = (Resolve-Path src/cli.ts).Path
$env:JR_INVOKED_AS = 'global-jr'
$lab = [IO.Directory]::CreateTempSubdirectory('jr-demo-').FullName
$env:JR_HOME = Join-Path $lab home
Push-Location plugins/generate
try {
  node $jr build "$lab/dist"
  node $jr publish "$lab/dist" "$env:JR_HOME/sources/local/generate"
} finally { Pop-Location }
Set-Location -LiteralPath $lab
node $jr use generate --source local
$package = node $jr project info generate | ConvertFrom-Json
$env:JR_GENERATE_PROVIDER = (Resolve-Path -LiteralPath (Join-Path $package.directory offline.mjs)).Path
node $jr generate profiles
'run: {$demo: {model: echo, prompt: hello}}' | Set-Content demo.yaml
node $jr generate preview demo.yaml
node $jr generate submit demo.yaml --output trial
$receipt = node $jr generate status trial/receipt.json | ConvertFrom-Json
```

## 按命令回执取件

沿用任一试跑会话。`status` 只读 `trial/receipt.json`，不联系渠道。确认批次完成后，用回执中的 `path` 读本次生成的文件：

```powershell
if ($receipt.state -ne 'completed') { throw '批次未完成，请检查原回执' }
$file = $receipt.items[0].files[0]
if ($file.bytes -ne 5 -or (Get-FileHash -LiteralPath $file.path).Hash -ne $file.sha256) {
  throw '文件与命令回执不符'
}
Get-Content -LiteralPath $file.path -Raw
```

应读到 `hello`（5 字节）。再试新批次时，`--output` 要选新目录。对[异步渠道](#异步查单)，原进程退出后用 `global-jr generate resume trial/receipt.json`（源码版用 `node $jr generate resume trial/receipt.json`）按原渠道版本续查带 `taskId` 的 `running` 项。受理不明时先对账，禁止重投。

## 在使用方项目中试用别名

沿用[从源码试跑](#从源码试跑)会话里的 `$jr`、临时目录 `$lab`、本地源和离线渠道。在 `$lab` 新建 `jr.yaml`。已有项目应合并下列声明，保留自己的其他配置。

```yaml
limits: {submit: 1}
plugins:
  media: {project: generate, source: local}
```

在同一 PowerShell 会话运行。这里的 `node $jr` 默认代表 `global-jr`；只有调用项目命令时临时切到 `jr`。

```powershell
$env:JR_GENERATE_ROOT = Join-Path $lab blobs
node $jr install --project .
$entries = node $jr plugin info media.generate --project . | ConvertFrom-Json
$entries | Select-Object kind, name, example
$tool = $entries | Where-Object kind -eq cli
$action = $entries | Where-Object kind -eq action
$params = $tool.example.args
try {
  $env:JR_INVOKED_AS = 'jr'
  node $jr $tool.name @params
} finally { $env:JR_INVOKED_AS = 'global-jr' }
@{run = @{('$' + $action.name) = $action.example}} | ConvertTo-Json -Depth 8 | Set-Content action.yaml
$results = node $jr run action.yaml | ConvertFrom-Json
```

[清单](jr.yaml)中的脚本命令用 `{args: [profiles]}` 提供参数，运行后列出 `demo/echo`。动作示例提供 `profile`、`model`、`prompt` 三个输入字段。把它放在 `run` 下的 `$media.generate` 中即可调用。

### 按动作摘要取件

这次 `run` 返回结果数组。动作把文件存入 `JR_GENERATE_ROOT`，文件名就是 `sha256`，不带扩展名。在同一会话中运行：

```powershell
$file = $results[0].result.files[0]
$path = Join-Path $env:JR_GENERATE_ROOT $file.sha256
if ($file.size -ne 6 -or (Get-FileHash -LiteralPath $path).Hash -ne $file.sha256) {
  throw '文件与动作结果不符'
}
Get-Content -LiteralPath $path -Raw
```

应读到 `sample`（6 字节）。服务执行的动作要向[原服务取件](#按托管回执取件)。

## 托管生成

1. **安装项目依赖**：沿用[使用方项目](#在使用方项目中试用别名)的 `media` 依赖和锁。其他项目先在 `jr.yaml` 中[声明依赖](../../docs/installation/releases.md#在本地项目中按名称声明依赖)，执行 `global-jr install --project .`。
2. **配置服务进程**：沿用安装时的 `JR_HOME`，将 `JR_GENERATE_ROOT` 设为服务状态文件同级 `blobs` 目录的绝对路径。运行时绑定渠道的服务还需设置 `JR_GENERATE_PROVIDER`。上面的离线会话已将这两个变量指向 `$lab/blobs` 和安装目录中的 `offline.mjs`。
3. **绑定动作**：在使用方清单同目录新建 `service.yaml`。下例仅供[受信的单用户本机](../../docs/hosting/batches.md#本机示例)，先选空闲端口和未使用的状态文件。首次初始化时将 `media.generate` 绑定为 `shot`：

```yaml
listen: '127.0.0.1:7310'
state: jobs.json
init:
  limits: {submit: 1}
  plugins:
    shot: {project: ./jr.yaml, alias: media, action: generate}
```

在使用方目录运行 `global-jr serve service.yaml`（沿用源码试跑会话时用 `node $jr serve service.yaml`）。确认 `started: true` 后保持运行。若端口已占用或返回 `started: false`，换空闲端口重试，不向已有实例提交或发出关闭命令。

### 按托管回执取件

另开 PowerShell 7.4+ 终端，准备好同版 `global-jr`，进入同一使用方目录。下面只用回环连接和离线渠道。首次提交时选未用过的提交号并留存；已有提交号时跳过下面的写文件和提交步骤。

```powershell
'run: {$shot: {profile: demo, model: echo, prompt: hello}}' | Set-Content shot.yaml
global-jr batch submit --config service.yaml --id trial-shot shot.yaml
```

用原配置和原提交号等回执。`wait` 遇到暂停或受理不明也会返回；只有 `done` 才能从 `result.files` 取摘要。服务端文件用 `service fetch` 下载到**新文件**，目标已存在时换路径，不要重提批次。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$batch = global-jr batch wait --config service.yaml trial-shot | ConvertFrom-Json
$item = $batch.items[0]
if ($item.status -ne 'done') { throw "请按原号核对：$($item.status)" }
$file = $item.result.files[0]
$saved = global-jr service fetch --config service.yaml $file.sha256 trial-shot.txt | ConvertFrom-Json
if ($saved.sha256 -ne $file.sha256 -or $saved.size -ne $file.size -or $saved.size -ne 5) {
  throw '下载结果与托管回执不符'
}
Get-Content -LiteralPath $saved.path -Raw
```

`fetch` 校验摘要后才写出目标文件。应读到 `hello`（5 字节）。只关闭自己启动的实例：`global-jr service shutdown --config service.yaml`。其他文件用法见[传入文件与取件](../../docs/hosting/files.md#传入文件与取件)。

### 托管回执与接续

按[原提交号](../../docs/hosting/batches.md#根据回执继续)查 `items[].status` 和 `progress`。异步原号保留在 `progress.id`，包括收片、成功和原单失败时。成功结果仍只有 `files`。

| `progress.stage` | 默认渠道 | [单卡渠道](#单卡派单渠道) |
| --- | --- | --- |
| `sending`、`unknown` | 受理不明，无尝试号，按原回执对账，禁止重发 | 保留 `attempt` 和两份占用，只接回唯一匹配的原单 |
| `running` | 保存原号后归还 `submit`，由原版本渠道续查 | `started: false` 表示已取号、尚未证实开跑。`started: true` 后可补下一项，仍受在途上限约束 |
| `collecting` | 按原结果引用和已保存文件接续取件 | 同样按原结果取件，取件期间不占派单窗口 |

换版时在使用方执行 `global-jr update media --project .`，由管理员[激活新版](../../docs/hosting/management.md#激活项目动作)。旧单接续需保留原制品和匹配的渠道。自行组合上传与生成实例见[回环示例](../../examples/generate/README.md)。

## 选择执行位置与额度

- **本地批次**：`generate submit` 和 `resume` 通过 JR 的批次入口执行。每个站点默认同时处理一项；在提交请求中用 `schedule.limits` 按站点名指定正整数。这个上限只管本次命令，两个终端各跑一次 `generate submit` 不会共用本地额度。
- **跨命令共用额度**：将动作绑定到[同一宿主](#托管生成)，在宿主设置 `submit`。独立应用按 [Runtime 项目接口](../../packages/runtime/README.md#选择执行环境)设置 `deployment`，让多个项目的动作指向同一实例的 `shot`。只把可交给宿主的输入按值传入，本地渠道、文件路径和槽位调用不能代替宿主授权。

默认托管动作在预检后用 `requestUsage` 申请 `submit`，保存申请号和目标，重开时按原号接回。获配后复核停发，停发时归还额度再等恢复。需要限制已受理任务时，按接入方式选[单卡派单渠道](#单卡派单渠道)或[自行组合的 createGenerate](../../examples/generate/README.md#按阶段接续)。

关闭托管调用方只结束本方等待。要撤销仍在排队的额度申请，先按[宿主管理说明](../../docs/hosting/limits.md#查额度和等待)查 `requestId`。提交前撤销成功，本项失败且不外发；若已获配，撤销不会回滚业务。申请号、宿主提交号和渠道原单号各有用途，查回执用宿主提交号，查上游用渠道原单号。

同一提示词可能对应多份订单，按[原回执接续](#托管回执与接续)。

## 随项目安装渠道

把 [Provider](provider.ts) 及其依赖打包进自己的项目，给两个入口传入同一个渠道实现：

- 命令调用 [`main(process.argv.slice(2), provider)`](cli.ts)。
- 动作调用 [`createAction(provider)`](action.ts)，导出返回的 `default`、`resume` 和 `cancel`。

参照[清单](jr.yaml)声明入口、额度和[动作输入](input.schema.json)，按[项目流程](../../docs/distribution/build.md#构建与发布)发布。安装时选用自己的项目名。绑定的入口直接使用包内渠道，真实凭据在调用时从包外读取。

## 运行时指定渠道

使用本项目的发行件时，把启动进程的 `JR_GENERATE_PROVIDER` 设为受信 `.mjs` 文件的本机绝对路径。模块默认导出 [Provider](provider.ts)。

## 渠道实现约定

随包绑定和运行时指定的渠道共用以下约定：

1. `profiles()` 列出站点与模型。`open(profile, model)` 返回线路、停发依赖和版本摘要。线路或适配器变化时更新 `version`（SHA-256）。
2. `plan()` 组装并校验输入，`preview` 只含可展示的摘要。`submit(ctx, order, save)` 外发前将 `order.state` 设为 `unknown` 并等待 `save()`（[单卡渠道](#单卡派单渠道)传入补件引用）。保存失败必须停止；实际发送前复核 `ctx.signal`、站点与账号停发状态以及渠道授权。同步交付直接返回 `Output[]`；异步受理后设置 `order.taskId` 和 `order.state = "running"`，返回 `undefined`。
3. 每项结果用稳定的 SHA-256 摘要 `ref` 标识，`read()` 返回已校验的字节和扩展名。账号、凭据及临时下载地址留在渠道端。

### 单卡派单渠道

以下是[托管动作](action.ts)读取的 [`Channel.dispatch`](provider.ts) 契约。`{mode: "observe"}` 拒绝新派单。使用 `{mode: "single", …}` 时，同一设备由一个宿主派单。例如，可将共享额度设为 `{submit: 2, inFlight: 2, notStarted: 1}`，动作初始 `uses: {submit: 1}`。`submit` 控制准备并发；后两项分别限制在途数和其中尚未证实开跑的数量。

1. **准备**：在 `submit` 中完成补件，设 `order.state = "unknown"`，等待 `save(prepared)`。传入可恢复的小型 JSON 引用，不含素材或凭据。动作保存引用后归还准备额度；从此处接续时，`plan` 从第四个参数取得原引用并复用。
2. **外发**：动作取得在途和待开跑额度各一份后，调用可选的 `beforeSend(signal, attempt)`。返回 `{reason, retryMs}` 时归还额度，稍后重试检查。只有 `save` 成功返回后才用 `order.attempt` 关联外发。受理不明时，`reconcile(attempt, signal)` 只能返回唯一匹配的原号。
3. **开跑**：异步受理后按[异步查单](#异步查单)接续。`query(ctx, order, started)` 核实原单开跑后执行 `await started?.()`。动作保存开跑证据后归还待开跑额度；取得结果并保存取件进度后归还在途额度，再读取文件。
4. **撤回**：请求停止尚未证实开跑的原单时，`withdraw(id, attempt)` 须核实仍可撤回且撤回已生效才成功返回。已开跑、身份冲突或证据不足时抛错，保留占用待核对。

### 异步查单

[Channel](provider.ts) 的 `query(ctx, order)` 只查 `order.taskId` 对应的原单。两个入口每次续查都只调用一次 `query()`，不会在它返回后自动循环。确认完成时返回非空的 `Output[]`；确认失败时设置 `order.state = "failed"` 并返回 `undefined`。仍在处理时：

| 入口 | 谁负责等待 | 保持 `running` 返回 `undefined` 的结果 |
| --- | --- | --- |
| [CLI](cli.ts) 的 `submit` 或 `resume` | 渠道可以只查一次，由调用方稍后再执行 `resume` | 本轮保存回执，批次未完成，命令非零退出。用原回执续查，勿再次 `submit` |
| [公开托管动作](action.ts) | 渠道应在 `query()` 内等待或间隔轮询，响应 `ctx.signal` 中止 | 动作无法确认原单进度，托管项会进入 `unconfirmed`。不能用这个返回值通知宿主稍后再轮询 |

同一渠道供两种入口使用时，在 `query()` 内等到终态。查单异常不等于上游已失败；保留原单身份，不能重新提交。`batch wait` 只等托管回执，不替渠道查上游。
