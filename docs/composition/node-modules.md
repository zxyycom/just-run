# 在 Node 项目中使用 JR 公开模块

应用可从指定的 JR 发行版按需取包，不用检出、构建或安装 JR。只有下表三包走这条分发路径，不发布到 npm，也不随全局 JR 升级。

| 要做什么 | 导入名 | 发行附件和版本来源 |
| --- | --- | --- |
| [按声明读取设置](../../plugins/settings/docs/development.md#从-node-调用) | `@just-run/settings` | `just-run-settings-<JR版本>.tgz`，与 JR 同版 |
| [识别原件、确定目标、凭本地确认出链](../../plugins/extensions/object-store/docs/integration.md#仅凭本地确认批量出链) | `@just-run/object-store-access` | `just-run-object-store-access-<Object Store版本>.tgz`，沿用 Object Store 版本 |
| [读写 SQLite 统计](../../plugins/extensions/metrics/README.md) | `@just-run/metrics` | `just-run-metrics-<Metrics版本>.tgz`，独立定版 |

三包都从包根提供 ESM 和类型声明。只有 Settings 另导出 `/explicit`、`/layers` 和 `/schema`。
要用默认客户端、JR 动作或命令，改选[完整 Object Store 插件](../../plugins/extensions/object-store/README.md#启用与离线试用)。

准备 Node.js 24.18+ 和 pnpm 11.9.0。下例在消费项目根用 Bash、GNU `sha256sum` 和 `tar`。已有锁和来源记录时，直接[按锁恢复](#换机时按锁恢复)。

## 选定来源和版本

- **正式件**：从 [zxyycom/just-run 发行页](https://github.com/zxyycom/just-run/releases)选择 `vX.Y.Z`，核对标签指向的提交。未发布或未列出目标包时，没有该版正式件。
  仅在已发布时可用 `https://github.com/zxyycom/just-run/releases/download/<标签>/<文件名>`。
- **只试候选**：获准后，在该仓库找到指定提交的 Release JR 手动预演，核对运行 ID，确认 Linux 上的 `build` 成功、`publish` 跳过。
  按该次构建的制品 ID 取得 `jr-candidate-<运行 ID>`，解压后应恰有六件附件和一份 `SHA256SUMS.txt`。临时制品会过期，不是正式版。

取同批 `SHA256SUMS.txt` 和所选附件。以清单里的实际文件名为准，不要把 JR 版本套给另外两包。

**先确认信任依据**。从受信发行或维护者交接记录独立确认来源和摘要。拿到转交目录时，在其中运行 `sha256sum SHA256SUMS.txt`，与独立记录的清单摘要比对。没有可信依据就停下；包和清单一起被换掉时，两者仍能互相吻合。

**试跑 TypeScript**：示例选齐三包。从所选提交或随版资料的 `examples/public-modules/` 取四个文件，原样保存到工作区外的新目录：
[package.json](../../examples/public-modules/package.json)、[tsconfig.json](../../examples/public-modules/tsconfig.json)、[main.mts](../../examples/public-modules/main.mts) 和 [confirm.mts](../../examples/public-modules/confirm.mts)。

在消费项目记录仓库、标签或预演标识、完整提交号，以及每个包的名称、精确版本和文件名。正式版可将标签单独写入 `jr-release.tag`（仅一行），供换机重取。
将已确认清单中所选文件的原行保存为 `jr-modules.sha256`，每件恰好一行。换机时使用这份记录，不从新到的清单重新选版或接受新摘要。

## 核对原件并安装

让项目忽略 `vendor/`、`node_modules/`、`dist/`。把所选原包按原名放入空的 `vendor/`，从项目根执行：

```bash
(cd vendor && sha256sum --check --strict ../jr-modules.sha256)
```

每件都应显示 `OK`。首次选版时，用 `tar -xOzf "vendor/<文件名>" package/package.json` 逐件核对 `name`、`version` 和 `exports`。每个入口都应有 `import` 和 `types`。

Settings 只外置 `ajv`、`yaml`，精确版本须与所选提交的 [Settings 清单](../../plugins/settings/package.json)一致。Access 和 Metrics 没有外置运行依赖。
缺件、来源或内容不符就停止，不安装也不改锁。

**首次选择**：把所需项合并进 `package.json`，保留已有字段。用核验过的实际版本替换尖括号部分，不含标签的 `v`：

```json
{
  "dependencies": {
    "@just-run/settings": "file:./vendor/just-run-settings-<JR版本>.tgz",
    "@just-run/object-store-access": "file:./vendor/just-run-object-store-access-<Object Store版本>.tgz",
    "@just-run/metrics": "file:./vendor/just-run-metrics-<Metrics版本>.tgz"
  }
}
```

运行 `pnpm install --no-frozen-lockfile --ignore-scripts` 生成锁，检查锁指向上述相对路径。
随项目保留 `package.json`、`pnpm-lock.yaml`、来源记录和 `jr-modules.sha256`，不提交 JR 制品。

### 换机时按锁恢复

从消费项目的干净检出开始，按原记录重取所选附件，放回相同路径并[核对原件](#核对原件并安装)。
若项目已锁定正式发布的三包并保存了 `jr-release.tag`，获准联网后可改用以下命令。它会新建 `vendor/`，用 GitHub CLI 一次重取三包并核验原摘要：

```bash
tag=$(<jr-release.tag) &&
  [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && -s jr-modules.sha256 ]] &&
  mkdir vendor &&
  gh release download "$tag" --repo github.com/zxyycom/just-run --dir vendor --pattern 'just-run-*.tgz' &&
  files=(vendor/*) && (( ${#files[@]} == 3 )) &&
  (cd vendor && sha256sum --check --strict ../jr-modules.sha256)
```

确认 `vendor/` 中只有记录的文件，每件都显示 `OK`。取件或核验失败就停止。通过后运行 `pnpm install --frozen-lockfile --ignore-scripts`，锁应不变。

首次安装和恢复都要能从受信来源取得所需的外置依赖，示例还需 TypeScript 工具链。能离线运行不表示能离线恢复。

## 核对实际导入和运行结果

只装了部分包时从下例删掉未选项。前两列包名和版本应与取件记录一致，后两列分别是包根和实际入口。入口应在本项目解析到的包目录中，不应借用作者目录或全局安装。

```bash
node --input-type=module <<'JS'
import { readFileSync, realpathSync } from "node:fs";
for (const id of ["@just-run/settings", "@just-run/object-store-access", "@just-run/metrics"]) {
  const root = realpathSync("node_modules/" + id);
  const pkg = JSON.parse(readFileSync(root + "/package.json", "utf8"));
  console.log(pkg.name, pkg.version, root, realpathSync(new URL(import.meta.resolve(id))));
}
JS
```

要比对入口内容，将 `sha256sum "<实际入口>"` 的摘要与下列结果对照。入口相对路径取包内 `exports["."].import`，去掉开头的 `./`。

```bash
tar -xOzf "vendor/<文件名>" "package/<入口相对路径>" | sha256sum
```

### 编译并分两次试跑

两个进程只用合成输入和临时数据库，无需真实凭据，不上传原件。

```bash
pnpm exec tsc --noEmit
pnpm exec tsc
node dist/main.mjs
node dist/confirm.mjs
```

- **`main.mts`：处理图片**。目录设置 `previews` 覆盖默认的 `inbox`，`source` 为 `directory`。识别出 68 字节的 `image/png`，目标桶为 `demo-images`。从统计库读回的 `rows` 只有一条对应记录。
- **`confirm.mts`：验证索引**。复用同一张 PNG，用本地替身响应 HEAD 和签名。客户端用包内 SQL 保存确认，`readLinks` 应命中，换成缺失的索引则拒绝。
  输出 `{"confirmed":1,"links":1}`，不打印链接。

安装版中的 Access 详解链接到同版源码。离线时，对照 `confirm.mts` 和 Access 包内 `exports["."].types` 指向的声明查用法。

### 搬移后离线复跑

另建空目录，放入相同的 `package.json`、`pnpm-lock.yaml` 和已核验的 `vendor/`。
在其中运行 `pnpm install --prod --frozen-lockfile --ignore-scripts`，核对锁未变。

将这里的 `package.json`、整个生产 `node_modules/` 和前面编译的 `dist/` 一起移到新的部署目录。保留内部链接和 Access 入口同级的 `index/*.sql`，不带 TS 源码、开发依赖或 `vendor/`。

在部署目录外只用 Node 复跑，路径换成部署绝对路径。两次输出应分别与搬移前一致。只跑 `main.mjs` 不能验证索引 SQL。

```bash
node /新目录/dist/main.mjs
node /新目录/dist/confirm.mjs
```

## 升级与回退

- **升级**：在新的项目副本按首次选择步骤核对新版。同名同版的摘要变了就停止并核对来源。核验通过后更新来源记录、依赖和锁，重新编译、核实加载版本和结果后再切换。
- **回退**：恢复旧声明、旧锁和原校验记录，重新取得旧件，按冻结锁恢复并复验。摘要不能代替原件；若来源会失效，提前在消费仓库外保留受信的原包。
