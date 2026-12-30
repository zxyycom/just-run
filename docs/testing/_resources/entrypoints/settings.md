# 复验插件设置：从源码取值到发行版改挂

从[入口验证](../../entrypoints.md#核对插件设置)选择源码、随版包或完整发行版。下面的数值来自各自的合成插件，不能把源码测试的夹具当成发行版的默认配置。

## 定位源码失败

在 JR 根目录运行 `node --test tests/projects/settings-*.test.ts tests/distribution/settings.test.ts`。按症状单独复跑表中链接的文件，例如 `node --test tests/projects/settings-cli.test.ts`。

| 怀疑哪一步 | 对照与预期 |
| --- | --- |
| [发现和归属](../../../../tests/projects/settings-discovery.test.ts) | 根项目和仅导出动作的直接依赖也能查到。同一声明的多个挂载只列一次，按稳定 ID 或挂载名点查时不打开无关 Schema |
| [单层和合并校验](../../../../tests/projects/settings-contract.test.ts) | 单层合法但合并后缺必填项，完整检查应失败 |
| [管理命令](../../../../tests/projects/settings-cli.test.ts) | 来源有歧义时按别名写入也失败，不建新文件、不改原文。文件请求[待取](../../../../plugins/settings/README.md#结果不完整时)时，`check` 退出 0，返回 `ok: false` 和 `requests`，`get` 退出 1。静态覆盖读到 75，模块未加载；撤销覆盖后受信读取才加载模块，得到 92 |
| [内联预检](../../../../tests/projects/settings-cli.test.ts) | 没有全局绑定时也能列出用户层整数的待取请求；同一表达式写在目录层应被拒。[允许对象的字段](../../../../tests/projects/settings-files.test.ts)仍按数据校验 |
| [文件请求预检与换版](../../../../tests/projects/settings-requests.test.ts) | 预检核对 `provides`、`load` 和 `run`，保留未展开的请求。改写请求后，旧计算仍返回给原调用方，不覆盖新版缓存 |
| [按需读取与并发](../../../../tests/projects/settings-demand.test.ts) | 内联质量优先，同层文件仍可补齐格式。暂停第一次计算，第二次应独立返回。同一实例再读时，`first` 复用同一版本最先成功的值，`each` 重新执行 |
| [隔离执行端](../../../../tests/projects/settings-boundary.test.ts) | 声明校验和分层取值可独立完成。主入口需要动作却缺执行端时应报错；组合内部命中部署动作也须拒绝，工作目录同名动作不能接管 |
| [提供方](../../../../tests/projects/settings-providers.test.ts)和[默认回调](../../../../tests/projects/settings-callbacks.test.ts) | 读取器按授权逐次取值，未授权时零调用。回调区分目标加载、实参校验、动作执行和结果校验。另查取消和诊断脱敏 |

## 在完整发行版中复验

使用同版安装目录，在源码目录外[隔离用户目录、工作目录和 `JR_HOME`](../../strategy.md#隔离与证据)，排除示例环境变量 `DEMO_PYTHON` 的影响。只操作临时副本。先按随版的[插件设置示例](../../../../plugins/settings/docs/development.md#声明插件设置)创建 `image-demo/`。以下步骤共用同一用户目录。

1. **模板和编辑器**。在 `image-demo/` 按[从模板开始](../../../../plugins/settings/README.md#从模板开始)初始化用户层，先不填值。`schemaFile` 应与同层 `schema` 输出等价，质量仍为 80。

   用支持 YAML Schema 的编辑器断网打开生成的 YAML，确认能看到质量说明、90 合法、101 越界。直接校验 JSON Schema 不能证明编辑器给出了提示。
2. **目录覆盖**。用户层填 90，再在当前目录设 75。用随版[独立文件读取设置](../../../../plugins/settings/docs/development.md#用独立文件读取设置)，对照 `jr image` 和 `global-jr settings explain image --in .`。两者应同为 `75 / directory`。
3. **改挂与打包**。在相邻空目录[改挂为 `picture`](../../../../plugins/settings/docs/development.md#在另一个项目改挂命令)，应读到 `90 / user`。再用 pnpm 11.9.0、tar 和 Bun 按[插件包验收](../../../../plugins/build/docs/package.md#打包与验收)改用包依赖。移开临时作者目录后，核对标识、版本、值和来源不变。
4. **共用值与覆盖**。在使用方按[共用一个值](../../../../plugins/settings/README.md#共用一个值)给用户层设置共用 `python`，再为 `picture` 单独覆盖。共用 Schema 不含 `quality`。让独立 Node 示例改查 `python`，与 CLI 对照，来源都应为 `user`。

   执行 `global-jr settings unset picture python --scope user --in .` 后，两者都应恢复为 `shared:user`。
