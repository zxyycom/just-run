# JR 云端发行

本机可生成候选，正式版由 [Release JR 工作流](../../.github/workflows/release.yml)从核准提交构建并交付通过 Linux 和 Windows 验收的同一批文件。**手动运行只预演；推送新版本标签会触发正式发行。** 运行远端工作流、操作标签和发布均须事先取得针对目标的授权。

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

- **预演**：手动选择分支或标签运行。即使选择标签，也只构建和验收候选。
- **正式发行**：先保护版本标签，限制创建、移动和删除。获准后为核准的提交新建并推送 `vX.Y.Z` 标签。工作流处理新建的 `v*` 标签，要求标签与源码版本精确匹配并检查发行说明。正式运行独立构建。

按作业核对结果：

1. **Linux 构建**：核对提交和子模块，恢复依赖并检查版本。正式运行还要核对标签和发行说明。通过后跑完整门禁，构建一次，验收独立入口、ZIP 和离线包安装、升级恢复及[公开包冷恢复](#验收公开-node-包)。
   核对 ZIP 完整性，按[七文件要求](#本机复验候选)复核原件，记录制品 ID 与清单摘要。
2. **Windows 试装**：按 ID 下载，试装前后复核七文件。隔离离线包，安装到空目录，核对版本及入口与本批单文件一致。
   以 `global-jr` 身份运行 `check` 和 `settings --help`，确认帮助含 `global-jr settings`，再用安装入口[复验换源和切回](../testing/entrypoints.md#核对全局发行别名换源)。不重复三包消费测试。
3. **正式发布**：仅此作业有 `contents: write`。复核七文件，确认制品 ID 与 Windows 验收的一致，从触发提交读取发行说明。
   确认同标签下无 Release 或草稿、远端标签仍指向该提交后，按清单点名上传六件及清单原件。完成后核对标签、说明、七个附件和摘要。

## 失败与重试

先记录运行 ID、提交、版本、制品 ID 和清单摘要，检查远端标签、草稿与已发布附件。针对目标重新取得授权后再操作。

- **构建成功，Windows 或发布失败**：仅重跑失败作业，复用原制品（申请保留 30 天）。同一次运行只有首次尝试能执行构建，重跑全部作业会在构建阶段停止。
- **构建失败、制品失效或身份不符**：停止自动重试。预演可以另起运行；正式发行须人工核对现场和原件后另定恢复方案。不要移动或重推已有标签，也不要以其他运行的新构建补件。
- **已有同标签 Release 或草稿**：工作流停止，不覆盖附件。CLI 上传失败时可能尝试清理草稿，先查实际结果。远端修复或删除需单独授权。
