# Generate：安装和接入渠道

[Generate](jr.yaml) 导出同名命令和动作。命令按站点名写请求，用本地批次回执查结果；[托管动作](#托管生成)按实例名写请求，凭服务提交号取件。

| 渠道何时确定 | 选用方式 |
| --- | --- |
| 启动命令或服务时 | 安装本项目，由运行进程[指定渠道模块](#运行时指定渠道) |
| 发布项目时 | [随项目安装渠道](#随项目安装渠道)，让命令和动作共用同一版渠道 |

## 从源码试跑

按[仓库说明](../../docs/development.md#从本仓运行)准备依赖和 Bun，在仓库根运行 [`node workflows/generate-project.ts`](../../workflows/generate-project.ts) 验证离线交付。手动试跑时，在仓库根新开 PowerShell 7.4+ 会话。若已构建 JR，可把第一行的 `src/cli.ts` 换成 `dist/just-run.min.mjs`，两种方式都在本会话显式选择全局入口：

```powershell
$jr = (Resolve-Path src/cli.ts).Path
$env:JR_INVOKED_AS = 'global-jr'
$lab = [IO.Directory]::CreateTempSubdirectory("jr-demo-").FullName
$env:JR_HOME = Join-Path $lab home
$env:JR_GENERATE_PROVIDER = (Resolve-Path examples/generate/offline.mjs).Path
Push-Location plugins/generate
try {
  node $jr build "$lab/dist"
  node $jr publish "$lab/dist" "$env:JR_HOME/sources/local/generate"
} finally { Pop-Location }
Set-Location $lab
node $jr use generate --source local
node $jr generate profiles
'run: {$demo: {model: echo, prompt: hello}}' | Set-Content demo.yaml
node $jr generate preview demo.yaml
node $jr generate submit demo.yaml --output trial
node $jr generate status trial/receipt.json
```

[离线渠道](../../examples/generate/offline.mjs)列出 `demo` 站点的 `echo` 模型。核对回执 `state: completed`，打开 `items[0].files[0].path` 指向的文本文件，内容应为 `hello`。

`status` 只读回执。对异步渠道，原进程退出后用 `node $jr generate resume trial/receipt.json` 按原渠道版本续查带 `taskId` 的 `running` 项。受理不明时先对账，禁止重投。

## 随项目安装渠道

把 [Provider](provider.ts) 及其依赖打包进自己的项目，给两个入口传入同一个渠道实现：

- 命令调用 [`main(process.argv.slice(2), provider)`](cli.ts)。
- 动作调用 [`createAction(provider)`](action.ts)，导出返回的 `default`、`resume` 和 `cancel`。

参照[清单](jr.yaml)声明入口、额度和[动作输入](input.schema.json)，按[项目流程](../../docs/distribution.md#构建与发布)发布。安装时选用自己的项目名。绑定的入口直接使用包内渠道，真实凭据在调用时从包外读取。

## 运行时指定渠道

使用本项目的发行件时，把启动进程的 `JR_GENERATE_PROVIDER` 设为受信 `.mjs` 文件的本机绝对路径。模块默认导出 [Provider](provider.ts)。

## 渠道实现约定

随包绑定和运行时指定的渠道共用以下约定：

1. `profiles()` 列出站点与模型。`open(profile, model)` 返回线路、停发依赖和版本摘要。线路或适配器变化时更新 `version`（SHA-256）。
2. `plan()` 组装并校验输入，`preview` 只含可展示的摘要。`submit()` 外发前将 `order.state` 设为 `unknown` 并等待 `save()`。异步受理后记录 `taskId` 和 `running`，同步交付则直接返回结果。
3. `query()` 只查原单。每项结果用稳定的 SHA-256 摘要 `ref` 标识，`read()` 返回已校验的字节和扩展名。账号、凭据及临时下载地址留在渠道端。

## 托管生成

1. **安装项目依赖**：在使用方的 `jr.yaml` 中[声明依赖](../../docs/installation.md#在本地项目中按名称声明依赖)，执行 `global-jr install --project .`。沿用离线示例时，在 `$lab/jr.yaml` 写入 `plugins: {media: {project: generate, source: local}}`，在 `$lab` 运行 `node $jr install --project .`。
2. **配置服务进程**：沿用安装时的 `JR_HOME`，将 `JR_GENERATE_ROOT` 设为服务状态文件同级 `blobs` 目录的绝对路径。运行时绑定渠道的服务还需设置 `JR_GENERATE_PROVIDER`。
3. **绑定动作**：按[服务配置](../../docs/hosting.md#准备与连接)设置连接和状态文件。下例配置与使用方清单同目录，首次初始化时将 `media.generate` 绑定为 `shot`：

```yaml
init:
  limits: {submit: 1}
  plugins:
    shot: {project: ./jr.yaml, alias: media, action: generate}
```

示例中 `submit` 限制并发提交数。异步任务保存上游单号后即归还名额。用离线渠道提交 `run: {$shot: {profile: demo, model: echo, prompt: hello}}`，凭[提交号](../../docs/hosting.md#根据回执继续)核对 `result.files`，按摘要[取件](../../docs/hosting.md#传入文件与取件)。

换版时在使用方执行 `global-jr update media --project .`，由管理员[激活新版](../../docs/hosting.md#激活项目动作)。旧单接续需保留原制品和匹配的渠道。自行组合上传与生成实例见[回环示例](../../examples/generate/README.md)。
