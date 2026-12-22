# 在本机试用 JR 开发制品

在独立 JR 仓库根目录新开 PowerShell 7.4+ 会话，使用 Node.js 24.18+。本机可直接试未提交改动，无需提交、推送、容器或 PR。改动归属见[跨仓贡献指南](contributing.md)。

## 选定本次制品

先给本次联调单独指定 `JR_HOME`：

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$trial = Join-Path ([IO.Path]::GetTempPath()) ("jr-" + [guid]::NewGuid())
$env:JR_HOME = Join-Path $trial home
$env:JR_INVOKED_AS = 'jr'
```

以下两种入口**选一个**。要验证当前工作树，先[准备源码环境](guide.md#从本仓运行)，再构建到本次专用目录。改过 JR 后从头重跑，用新目录区分每次输出。

```powershell
bun run build "$trial/out"
$entry = (Resolve-Path "$trial/out/just-run.min.mjs").Path
```

已有待测制品时，直接取其绝对路径。下面以已有的 `dist` 为例，不执行构建；旧制品不会自动包含后续源码改动。

```powershell
$entry = (Resolve-Path ./dist/just-run.min.mjs).Path
```

## 用笔记项目核对入口和结果

以下示例只[计算标题长度](../../examples/command-tree/text.mjs)，不安装、不写业务数据、不连接服务。

```powershell
$env:JR_INVOKED_AS = 'global-jr'
node $entry check
node $entry run --project ./examples/command-tree ./examples/command-tree/count.yaml
```

确认 `check` 返回 `ok: true` 且 `entry` 等于 `$entry`。[请求](../../examples/command-tree/count.yaml)应返回 `[{"id":"default","result":11}]`。`--project` 指定动作来源，请求文件路径相对当前工作目录。

同一制品也能从项目内调用。下面应输出 `11`：

```powershell
$env:JR_INVOKED_AS = 'jr'
Push-Location ./examples/command-tree
try { node $entry notes count "Quick start" } finally { Pop-Location }
```

换到业务仓时，把上段目录换成受信项目根目录，把 `notes count "Quick start"` 换成已确认无副作用的本地命令。保留 `node $entry`，避免命中日常的 `jr`。直接导入库或调用已部署服务的代码不会随 CLI 换版。

记录制品路径、`(Get-FileHash $entry).Hash`、输入和结果。关闭会话即可沿用原来的稳定版；本次构建目录会保留。无需改 PATH、创建命令链接或切换服务。
