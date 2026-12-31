# Design

让 Release JR 在同一批候选里验收三个 Node 包，用仓库外的 TypeScript 项目验证下游能按锁恢复和搬移。

## Context

基线 `c2afe2f` 的[发行请求](../../requests/release.yaml)只把 Settings 列入同版组件，同时检查 Object Store 等插件对 Settings 的精确依赖。

当时[发行脚本](../../scripts/release.ts)在暂存目录生成 ZIP、独立入口和离线包，验收前后核对摘要，成功才移交新目录。
[工作流](../../.github/workflows/release.yml)只检查这三件和清单，Windows 和发布作业按制品 ID 下载；发布命令另列附件。

三个插件都在[开发清单](../../scripts/dev-plugins.json)里。这能让作者按锁准备依赖，不能证明消费方可取得同一份包：

- [Settings 制备](../../scripts/pack-settings.ts)输出完整 JR 内的包目录；[现有测试](../../tests/integrations/settings-package.test.ts)复用作者的运行依赖和类型环境。
- [Object Store](../../plugins/extensions/object-store/package.json)声明 Settings 精确版本，开发时用[工作区覆盖](../../plugins/extensions/object-store/pnpm-workspace.yaml)链接源码。
  两个 `.mjs` 由[资源动作](../../plugins/extensions/object-store/build.ts)生成，不走[直接 TS 入口的声明生成](../../plugins/build/package-modules.ts)。
- [Metrics](../../plugins/extensions/metrics/package.json)有独立版本和纯 TS 入口；[库制包脚本](../../scripts/pack-library.ts)已可生成本地包，调用方仍缺稳定取件路径。

## Goals / Non-Goals

按需选装，按项目恢复和切换。保留 `@just-run/object-store` 的 `/access.mjs` 和 `/defaults.mjs` 两条导入路径。新包从包根导入，不带子路径。
不从全局 JR 内取件，不另建依赖锁，不改变默认安装、JR 命令与动作的可见性，不向 npm 发布。

## Decisions

### Intended Change

按[分发决策](../../docs/records/decisions/261231-distribute-public-node-modules.md)选定三包。[云端发行](../../docs/records/decisions/261225-publish-jr-from-a-cloud-workflow.md)负责从指定提交构建一次、验收和交接原件。

#### 七文件候选

保留 `just-run-<JR版本>.zip`、`just-run.install.mjs`、`just-run.min.mjs`，增加下表三份可选附件。六件共用一份 `SHA256SUMS.txt`，共七个文件。

| 附件名 | 包名 | 包版本来源（括号内为基线，非已发布声明） |
| --- | --- | --- |
| `just-run-settings-<包版本>.tgz` | `@just-run/settings` | [Settings](../../plugins/settings/package.json)，与 JR 同版（0.3.0） |
| `just-run-object-store-access-<包版本>.tgz` | `@just-run/object-store-access` | [Object Store](../../plugins/extensions/object-store/package.json)（0.8.0） |
| `just-run-metrics-<包版本>.tgz` | `@just-run/metrics` | [Metrics](../../plugins/extensions/metrics/package.json)（0.1.0） |

JR 版本标识发行批次，不代替后两包[各自的版本](../../docs/records/decisions/261225-resolve-linked-versions-for-release.md)。按声明定版，逐一核对文件名与包内身份。内容改变须另定新版，不覆盖原件。

#### 封包与依赖

由作者端准备可发布的目录，交付 pnpm 原包，不在归档后修补。

- **Settings**：直接从本批 JR 构建目录的 `packages/settings` 制包，不再编译。保留根、`/explicit`、`/layers`、`/schema` 四个导出及类型。
  内部链接不外泄，`ajv`、`yaml` 外置，由消费锁恢复。
- **Object Store Access**：首版只交付[全参数入口](../../plugins/extensions/object-store/access.ts)。采用独立包名，避免与同版完整插件混淆，也不要求安装 `defaults` 所需的 Settings。
- **Metrics**：沿用[独立库制包](../../scripts/pack-library.ts)和根入口声明，运行使用 Node 内置 SQLite。

#### Access 的声明与资源

[通用 TS 库构建](../../plugins/build/docs/resources.md#模块与资源定位)可能移动入口，拒绝用 `import.meta.url` 定位资源。
[对象索引](../../plugins/extensions/object-store/confirm.ts)依赖这个相对位置，因此由插件的 [buildAccessPackage](../../plugins/extensions/object-store/build.ts) 从同一份 `access.ts` 准备运行文件和声明，再由发行脚本制包。

- 沿用 Bun 客户端构建，包根入口指向 `access.mjs`。同级 `index/` 保留 `schema.sql`、`hit.sql`、`remember.sql`、`prune.sql`。
- 把 `aws4fetch`、`magic-bytes.js` 和来自 `options.json` 的配置编入 ESM，按实际构建输入附上第三方许可原文。访问包无外置运行依赖。
- 用 TypeScript 7 按严格 NodeNext 只生成声明树，入口为 `types/access.d.ts`。
  用 `--stripInternal` 排除 [SDK 的内部类型补充](../../plugins/extensions/object-store/r2.ts)，消费方无需安装 SDK 或补写声明。

#### 从来源到项目锁

1. 对已提供这些附件的正式版本，从受信仓库的指定发行标签和对应提交确认附件，记录来源、包名、精确版本、文件名及 SHA-256。候选用指定提交和原件目录模拟取件，不写成已发布地址。
2. 取件后对照已信任的摘要，再核实包内身份和依赖。不能只从同一未核验来源重取清单和包；冻结恢复不得重新接受新摘要或改选最新版。
3. 取到的包暂存于消费仓库忽略的相对目录（如 `vendor/`），用 `file:./vendor/<文件名>` 声明依赖。首次用 pnpm 11.9.0 安装，保留 `package.json`、`pnpm-lock.yaml` 与来源校验信息，不提交包。
4. 换机先按同一路径恢复已验原件，再 `pnpm install --frozen-lockfile`。外部依赖和 TS 工具链也须能按锁取得。
5. 在独立目录准备新版，核对实际导入和内容后再切换。失败保留原选择；回退恢复旧声明、锁和校验信息，复用或重取已核验旧件，不修改全局 JR。

### Resulting Impacts

#### 本仓和工作流验收

- [发行脚本](../../scripts/release.ts)显式选包，不从开发清单推导。复用已有版本、构建和[摘要动作](../../plugins/build/release.ts)。
  核对实际归档的导出、依赖、声明和资源；摘要清单按文件名排序。验收后复查七文件集合、清单及验收前摘要，失败不交出目录。
- 本地与工作流共用[候选验收](../../tests/distribution/release-assets.integration.ts)入口，保留原三件、升级失败恢复和随版 Settings 检查。传入本批原包，避免测试另建一份好包掩盖坏件。
- 发行脚本交出首次生成的清单摘要 `sumsHash`。Linux 在[消费专项](../../tests/distribution/public-modules.integration.ts)前后按此摘要、实际包版本和六行清单核对原件。
  Windows 和发布作业按单个制品 ID 下载，同样核对清单和七个非空普通文件的确切集合及内容，防止多余件或连清单换件。
- Windows 试装离线包并验证 [JR 换源](../../tests/distribution/source-switch.integration.ts)，不代替三包的升级回退。仅新建版本标签触发的发布作业有写权限，复核两端制品 ID、标签和提交后才能上传点名的七个文件，不重建、不换件。

#### 独立项目与使用说明

- 从[用户入口](../../README.md)和各插件说明能找到同一条取件与恢复路径。JR 说明跨包选择、校验、换机、部署和回退；插件说明 API 和资源。示例可脱离仓库使用，区分维护者制包与用户安装。
- 先单装各包，尤其在没有 Settings 时单用 Access；再在两个新消费目录按同一记录恢复，隔离用户目录、`JR_HOME`、包存储和缓存，检查真实解析路径。
  用项目自己的 TypeScript、Node 类型严格检查并编译，不跳过声明检查；错误调用应被拒绝。
- 迁移编译输出、生产依赖及资源，不带作者目录、开发工具或制品缓存。用 Node.js 24.18+ 从另一工作目录离线执行，不访问真实 R2、不上传或回显链接与凭据。

搬移后核对以下结果：

1. `createSettings` 按插件声明解析合成配置，值和来源区别于默认值。
2. 用 `identify` 核对 PNG 的媒体类型、大小和摘要，用 `destination` 核对目标。通过公开客户端和模拟确认执行包内 SQL，给 `readLinks` 注入测试签名器，核对命中与未命中的差别。
3. `writeMetrics` 写入一条，`readMetrics` 重新打开临时库核对条数和内容。

## Risks / Trade-offs

- **冷恢复不等于离线运行**。取件和第三方依赖恢复需说明允许的来源；无外网可用受控本地源复演，记录实际请求。[预热缓存或仅加 `--offline`](../../docs/testing/integrations.md#离线制品联验)不能证明冷恢复或零外联。
- **缺 SQL 可能只表现为未命中**。用有效确认的正例和删去测试副本 SQL 后的新进程反例区分，不以空库报错或列出文件代替成功读取。
- **来源可用性**。摘要不是备份，旧版本须有可重取或已保留的原件。工作流的临时制品不能当作长期发行源；[预演](tasks.md#最终提交后的交接)也不能证明正式版已可下载。

## Open Questions

无。

## Implementation Observations

截至 `8c14026` 的阶段交接仅覆盖[准备](tasks.md#readiness)和[实施](tasks.md#implementation)至 1.4。Metrics 随包说明已有并行改动，最终快照须重建候选并重新核对摘要。

**Linux x64 实测**（Node 24.18.0、Bun 1.4.4、pnpm 11.9.0、TypeScript 7.0.2）：

- Access 通过严格类型检查，拒绝九组错误调用。搬移后执行四份 SQL，模拟确认后能读链接，移除 `hit.sql` 则拒绝出链。
  原完整插件、[CLI](../../tests/integrations/object-store-cli.integration.ts) 和两个[单选模块](../../tests/integrations/extension-modules.integration.ts)复验通过。
- `bun run release --check-version`、`bun run release ./candidate` 和七件校验通过。
  Settings 0.3.0 四个入口及声明与随版包一致，Access 0.8.0、Metrics 0.1.0 均与各自清单一致。
- 三包单装、联合编译和搬移通过。换目录冻结恢复用了预热缓存和受控回环源，不能证明冷恢复。
- 离线安装后，同版同内容的 JR 全局换源和切回通过；三包的[升级和回退](tasks.md#verification)仍需用不同版本验证。
- `bun run gate --scope distribution --scope integrations` 指定两域 147 项通过。该次包含并行文档和随版脚本改动，不是全量门禁。

**工作流静态审查**：核对了手动预演只读、发布条件、制品 ID 和点名上传。

**Linux 模拟**：合成候选的缺件、多件、错版及连清单换件等 35 组反例均被拒绝。模拟 Windows 步骤时，错版或入口不同不会交出 ID。

**待云端实测**：工作流识别、实际制品传递、空缓存从公开源恢复依赖和 Windows 试装换源，按[最终提交后的交接](tasks.md#最终提交后的交接)另验。
