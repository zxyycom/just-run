# 切换 JR 环境时，插件来自哪里？

2026-12-28 · Linux x86_64 · Node.js 26.8.2 · pnpm 11.9.0。前两组用 JR `ebf5d07` 的源码入口，第三组用同一基线上新增的宿主制包脚本，另列 #20 修复前后的结果。

**同名同版不代表同一份实现。** 固定宿主和工作目录，只换 `JR_HOME`，`run --global` 调用的 `book.read` 就能分别来自发行件、源码和 pnpm 包。要核对来源，看使用方的绑定和动作返回值。

## 对照一：换环境会查到什么

在独占临时目录隔离 `HOME`，准备三个互不嵌套的 `JR_HOME`。各自的 `jr.yaml` 都将 `book` 绑定到自己的源码清单，另在 `sources/local/notebook/jr.yaml` 放一份未启用的发行清单。
工作目录固定为第四个项目，也有自己的 `book`。源码动作模块顶层抛错，以检查查询是否导入实现。

用新进程运行 `JR_INVOKED_AS=global-jr node <仓库>/plugins/launcher/main.ts <参数>`，只换 `JR_HOME`。表中为查到的 `notebook` 版本：

| 参数 | 日常 | 开发 | 临时 |
| --- | --- | --- | --- |
| `search --kind plugin --from book` | 1.0.0 | 2.0.0 | 3.0.0 |
| `search --kind plugin --from book --in .` | 4.0.0 | 4.0.0 | 4.0.0 |
| `deps --source local` | 1.1.0 | 2.1.0 | 3.1.0 |

临时环境分别搜索只出现在日常插件说明和未启用发行清单说明中的词，均返回 `[]`。换回日常环境，`search --kind action --from book` 得到 1.0.0。12 次查询均退出 0，前后临时目录内的文件路径和字节一致。

[本地搜索](../../../plugins/manager/docs/search.md#限定范围)查所选项目及可解析的直接绑定。[查询发行源](../../../plugins/manager/docs/query.md#查询发行源)查的是该 `JR_HOME` 配置的源。前者无命中，不能说明后者没有这个工具。

## 对照二：同名同版能否区分来源

另建一组空目录。提供方均为 `notebook@1.0.0`，公开 `read: ./read.mjs#read`，只返回各自的标记。使用方均以 `book` 为别名。

| 使用方 | `plugins.book` | 准备方式 |
| --- | --- | --- |
| 日常环境 | `{release: notebook, source: local, version: 1.0.0}` | 本机源的 `artifacts.default` 列模块地址和实际摘要。用上述全局入口执行无目标的 `install`，生成 `jr.lock` |
| 开发环境 | `../checkout/jr.yaml` | 直接引用同级源码项目 |
| 临时环境 | `{package: notebook}` | 将包清单、JR 清单和 JS 用 `pnpm pack --out <临时目录>/notebook.tgz` 制包；使用方声明 `file:../notebook.tgz` |
| 工作目录 | `./own/jr.yaml` | 另备项目自己的实现及请求 `query.yaml`：`run: {$book.read: {}}` |

临时环境执行 `pnpm install --offline --ignore-scripts --ignore-workspace` 后移开作者目录和原包。保持工作目录和源码宿主不变，依次选日常、开发、临时、日常环境：

| 参数 | 日常 → 开发 → 临时 → 日常 |
| --- | --- |
| `deps book` | `local` → 源码清单绝对路径 → `pnpm:notebook` → `local` |
| `search --from book --kind action` | 每次只命中 `read@1.0.0` |
| `run --global query.yaml` | `release` → `checkout` → `pnpm` → `release` |

在临时环境改用 `run --in . query.yaml` 返回 `project`。所有命令退出 0；查询和执行前后，四个根目录的声明和锁逐字节一致。临时环境有 `pnpm-lock.yaml`，没有 `jr.lock`。

## 对照三：换成两个安装版宿主

按[宿主制包步骤](../../development/build.md#将-jr-作为普通-node-项目制包)生成默认版 `0.3.0` 和试版 `0.4.0-local.1`。
在仓库外的两个项目分别用本地原包生成锁，执行 `pnpm install --offline --ignore-scripts --prod --frozen-lockfile`。安装后移开制包目录和原包，显式调用项目内入口。

- **换宿主**：两个宿主用同一组 `JR_HOME` 和同一工作目录，重复对照二的 `search` 和 `run --global`。这次 pnpm 插件读取包内 SQL，两版都依次返回 `release`、`checkout`、`SELECT 1;`、`release`。
- **缺件和冲突**：临时环境缺少必需包，或日常环境只改同名绑定、保留旧发行锁，执行均失败。两个锁都未改写。
- **只升级一方**：先恢复原包，再升级第一个项目。第二个项目的 pnpm 锁逐字节不变。将其锁和包清单复制到新目录冻结恢复，项目内动作和重挂命令仍读到 `SELECT 1;`。移走原包后能运行，不代表只凭锁就能重装。

### 包版本能否证明执行时用了这一版？

**#20 修复前**，试版的 `package.json` 和 `jr.yaml` 版本一致，`global-jr check` 指向安装目录，却不报告 JR 版本。

给返回 `ok` 的动作所在项目写 `runtime: 0.4.0-local.1`，用试版的 `global-jr run --in . query.yaml` 执行，报“当前 0.1.0”。仅改为 `runtime: 0.1.0` 即成功。

**#20 修复后**，改按[实际宿主版本](../decisions/261228-check-runtime-against-active-host.md)判断。[安装版复验](../../../tests/distribution/node-project.integration.ts)中，试版自检报告 `jr: 0.4.0-local.1`，使用方声明同版要求时调用成功。

## 结论的范围

- 换宿主用另一份入口，固定入口换 `JR_HOME` 改变的是全局环境。`global-jr` 选择全局命令；[请求的动作来源](../../../plugins/local/README.md#选择动作来源和输入)默认是最近项目，用 `--global` 才从全局取动作。
- 独立 `JR_HOME` 不隔离同一业务目录的写入，也不改变 pnpm 工作区边界。改依赖的试装用了独立消费目录。
- 前两组实验目录已回收。未访问远端、切换真实服务或验证 Windows，也未验证受管 `jr` 自动选版或全局回退。
