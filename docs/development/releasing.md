# JR 云端发行

本机可生成候选。[Release JR 工作流](../../.github/workflows/release.yml)只在 Linux（Ubuntu）上构建、核验和发布。**手动运行只预演；新建并推送版本标签才触发正式发行。**
运行远端工作流、操作标签和发布均须事先取得针对目标的授权。

## 本机复验候选

在隔离工作副本按[源码准备](setup.md#从本仓运行)对齐目标提交及递归子模块、恢复依赖。另备 `zip`、`unzip`、`tar` 和 `sha256sum`。从仓库根目录逐条执行，失败即停：

```sh
bun run release --check-version
bun run gate --all
bun run release ./candidate
(cd ./candidate && sha256sum --check --strict SHA256SUMS.txt)
```

- **版本**：首条命令输出 JSON，取 `version`。JR 只接受不含预发行和构建标识的 `X.Y.Z`。可在候选命令的输出路径后加对应标签（如 `v0.3.0`）检查匹配；本机命令不检查发行说明，不上传制品。
- **输出**：`./candidate` 必须尚不存在。发行脚本在暂存目录执行[附件验收](../../tests/distribution/release-assets.integration.ts)，与验收前的摘要复核后才移交目录。保留返回的 `files` 和清单摘要 `sumsHash`。
- **独立消费**：另用本批原件[验收公开 Node 包](#验收公开-node-包)，不另行制包。试装遵守[隔离要求](../testing/strategy.md#隔离与证据)。

| 文件 | 用途 |
| --- | --- |
| `just-run-<JR版本>.zip` | 本地发行源，顶层为 `jr.yaml` 和 `<JR版本>/` |
| `just-run.min.mjs` | 独立命令入口，含 Skill |
| `just-run.install.mjs` | 自带安装器的离线包 |
| `just-run-settings-<JR版本>.tgz` | 从本批完整构建的 `packages/settings` 直接制包，保留四个入口及声明，外置 `ajv`、`yaml` |
| `just-run-object-store-access-<包版本>.tgz` | 取 [Object Store 版本](../../plugins/extensions/object-store/package.json)，只交付[全参数客户端](../../plugins/extensions/object-store/build.ts)、类型和同级索引 SQL |
| `just-run-metrics-<包版本>.tgz` | 取 [Metrics 版本](../../plugins/extensions/metrics/package.json)，沿用[独立库制包](../../scripts/pack-library.ts) |
| `SHA256SUMS.txt` | 按文件名排序的六行 SHA-256，不含清单自身 |

消费前后都核对：目录中恰有上表七个非空普通文件，清单的 SHA-256 与原 `sumsHash` 一致，再逐件核验。仅运行 `sha256sum --check` 不能发现多余文件或连同清单一起换件。

### 验收公开 Node 包

三包是[可选附件](../composition/node-modules.md)，不改变 JR 默认安装。用 pnpm 11.9.0 和 tar，给[消费验收脚本](../../tests/distribution/public-modules.integration.ts)选择一种第三方依赖来源：

- **空缓存，外部源**：须获准访问外部依赖源。按 Release JR 的 Linux 消费步骤显式传入
  `JR_PUBLIC_MODULES_REGISTRY=https://registry.npmjs.org/` 和 `pnpm_config_offline=false`。
- **空缓存，受控回环源**：设 `JR_PUBLIC_MODULES_REGISTRY=http://127.0.0.1:<端口>/` 和 `pnpm_config_offline=false`。
  回环源须提供元数据和包体。隔离外部源，核对实际请求去向。
- **预热离线回放**：设 `pnpm_config_offline=true`、`pnpm_config_registry=http://127.0.0.1:<端口>/`，用[回环源](../testing/integrations.md#离线制品联验)提供元数据。
  用 `pnpm_config_store_dir`、`pnpm_config_cache_dir` 指定独占的预热存储与缓存。这不证明冷恢复。

在仓库根运行 `node tests/distribution/public-modules.integration.ts "$PWD/candidate"`，传已核验的附件目录绝对路径，不传 JR 构建目录。

- **逐包验证**：在彼此独立的项目中各装一包，严格编译，核对包内声明和实际导入路径。Access 不应借用 Settings。
- **三包联用**：用示例验证首次安装、换目录冻结恢复和严格编译。核对原包摘要、锁、实际导入路径和声明。
- **搬移运行**：移走构建目录后，分别复查图片统计和模拟确认出链。移除测试副本的 `index/hit.sql` 后，新进程应无法通过出链验证。

**换版另验**：用两组可区分的包验证 A → B → A，核对实际版本和摘要。同版换件不能替代 A，回退用 A 的原件和原锁。

## 准备正式提交

1. 需要改版时，仅在获准的独占工作副本运行 `bun run release --set-version X.Y.Z`（换成目标版本）。按[发行请求](../../requests/release.yaml)核对根版本、同版 Settings 和各插件的 Settings 依赖。
   插件自身[单独定版](../../plugins/build/docs/versions.md)。已分发的包内容变化时须另定新版本，不用同版新件替换旧件。
2. 核准的提交须包含定版结果和非空的 `docs/releases/<版本>.md`，例如 [0.3.0 发行说明](../releases/0.3.0.md)。从干净检出[复验候选](#本机复验候选)，确认[随版说明](documentation.md#准备随版资料)中的同版源码链接可访问。

## 云端预演和发行

默认分支已有工作流后，按目的选择触发方式：

- **预演**：选择获准的分支手动运行 `workflow_dispatch`，无需创建标签。核对触发提交、`build` 成功和 `publish` 跳过。即使手动选择已有标签也不会发布。
- **正式发行**：先保护版本标签，限制创建、移动和删除。获准后为核准的提交新建并推送 `vX.Y.Z` 标签。工作流处理新建的 `v*` 标签，独立构建，不复用预演制品。

云端检查用来核验交付契约。[使用者反馈](contributing.md#维护者如何处理和回复)用来判断实际体验，不是统一的发版条件。

### `build`：构建候选

核对提交和递归子模块，恢复依赖并检查版本。正式运行还须确认标签与源码版本精确匹配、发行说明非空。
通过主线门禁后只做一次发行构建，核验 ZIP 完整性、独立入口、ZIP 和离线包安装及升级恢复。

在[三包冷恢复](#验收公开-node-包)前后按[七文件要求](#本机复验候选)复核原件，上传为 `jr-candidate-<运行 ID>`。记录运行 ID、提交、版本、制品 ID 和原清单摘要 `sums-hash`。

### `publish`：发布原件

仅此作业有 `contents: write`。确认 `build` 返回唯一的制品 ID，按该 ID 下载，对照 `build` 的文件名和 `sums-hash` 复核七文件集合、清单和逐件摘要，不重建。

从触发提交读取发行说明。确认同标签下无 Release 或草稿、远端标签仍指向该提交后，点名上传六件及清单原件。完成后核对标签、说明、七个附件和摘要。

## 失败与重试

失败先停止，保留已有的运行和制品记录。重试或远端修复须另获授权。同一次运行仅首次尝试允许构建，不要重跑全部作业。

- **预演失败**：若获准再次预演，核对目标提交后另起一次手动运行。
- **正式构建失败、制品失效或身份不符**：人工核对现场和原件，另定恢复方案。不要移动或重推已有标签，也不要用其他运行的新构建补件。
- **仅发布失败**：先查远端标签、草稿与已发布附件。CLI 上传失败时可能尝试清理草稿；已有同标签 Release 或草稿时不覆盖。
  只有标签仍指向原提交、无同标签 Release 或草稿且原制品可核验时，才单独重跑失败的 `publish`，复用本次 `build` 的原件（申请保留 30 天）。
