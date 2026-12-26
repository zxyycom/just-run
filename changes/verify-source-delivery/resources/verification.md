# 按来源验收交付与升级

Linux x64（WSL2），初始制品来自 JR `9482cbc`，调度内核 `6f8563c`，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。独立检出、临时 HOME、JR_HOME，本机缓存副本，使用本地来源与回环服务。以下 `$out` 和 `$candidate` 是仓库外两个新路径。

## JR 发行源和单包安装

在[全量门禁](../../../docs/development/guide.md#选择检查)及三个独立扩展通过的源码快照生成本机候选。未上传、更新真实安装、启用全局命令或改变版本。

```bash
bun run build "$out"
JR_INVOKED_AS=global-jr node "$out/just-run.min.mjs" check
bun run release --check-version
bun run release "$candidate"
(cd "$candidate" && sha256sum --check --strict SHA256SUMS.txt)
```

- 版本 `0.3.0`，`check` 返回 `ok: true`，README 指向构建目录。单文件、ZIP 和离线安装包三项摘要均匹配。
- 候选命令实际运行[附件验收](../../../tests/distribution/release-assets.integration.ts)。先只给接收端离线包，另从 ZIP 中的发行源安装，两者受管文件一致。模拟旧入口和用户文件，损坏的发行源升级失败，旧版仍可用；改用有效离线包可升级。

## 应用与依赖选择

```bash
node tests/distribution/project-delivery.integration.ts "$out"
node tests/distribution/ignored-optional-delivery.integration.ts
node tests/distribution/attachment-delivery.integration.ts
node tests/installation/bundled-packages.integration.ts
node tests/installation/management-author.integration.ts "$out"
```

- 词典应用接收端 PATH 为空，只提供兼容 Node 和包。安装后移走来源、迁移目录仍可查词；保留现场覆盖，撤销后采用新版默认端口，数据继续计数。缺失、摘要不符、无效覆盖均在启动前停止。
- 缺席的可选依赖不妨碍生产路径；显式选入的开发包能独立使用，原锁不变。源码、插件包和 JR 发行制品按同一个服务入口和程序资源运行。
- 随版包专项 10 项通过，已有锁不被更换，pnpm 解析失败会撤回新增覆盖和压缩包。随版管理动作能从独立入口安装并启用作者目录。

## 未随主线默认准备的插件

```bash
node plugins/extensions/mihomo/test/mihomo.integration.ts
node plugins/extensions/system-one/test/consumer.integration.ts "$out"
```

Mihomo 在前一阶段的独立检出验证，模拟管道，JR 摘要和 Node 观测、测量、类型均通过。
Magpie 包可从消费项目导入 `/native`。System One 的应用包未安装 Magpie 和 Metrics，显式与设置选择的两个合成通道都能处理判断题。
这三项生成后导出补全源码审计中的三个缺件，不代表已连接真实 Windows 服务或发送外部请求。

## 跨语言调用

用交付目录的 Python 和 Rust 客户端分别运行 `python3 -B -m unittest discover` 和 `cargo test --frozen`，各通过两项。
本机离线缓存没有 `setuptools==82.0.1`，未验证 Python wheel 制作和安装。
另在[跨语言专项](../../../tests/service/clients.integration.ts)的临时副本中把 wheel 打包和安装两步换成向空 venv 复制交付的 `jr_client`。
其余检查不变：两种语言的文档示例、互查原单、执行次数、首包丢失、授权、超时和业务状态通过。未用这次结果代替标准安装专项。

## 源码测量

直接构建执行测量会得到一个没有资源的模块，运行时找不到子进程入口 `quota-contention.ts`。同类动作还会按源码相对路径寻找探针、启动器和媒体实现。

五份测量清单标明仅供源码使用。在各自的资源准备动作中拒绝不完整的独立交付，并给出对应的[维护命令](../../../docs/development/performance.md)。五次调用构建动作均退出 1，未产生制品。另一个项目只构建普通命令时计数得到 5；显式嵌入测量才触发拒绝。根项目仍默认排除五个开发绑定。
未运行需要完整媒体环境的 `measure-native-process`；只用替身核对子进程路径和参数。

在原区运行 `bun run just-run measure-<场景>`，startup、execution、runtime 和 service 均完成。启动自检完成 3 次，额度两组分别 64 和 256 个任务均获配。运行库与服务用临时工作区和回环实例。

## 按指定源更新

```bash
node tests/distribution/release.integration.ts
node tests/installation/install-author.integration.ts
node --test tests/installation/{install,sources,artifact-store}.test.ts tests/projects/versions.test.ts
node --test tests/installation/{managed-delivery,delivery-site,delivery-archive}.test.ts
```

两项集成、31 项安装和选版、16 项受管交付测试通过。预取后再启用，缓存中传递依赖的相对路径可能比原声明少 `./`。更新同版时此前误报换件；改后对同一目录源按实际位置比较，保留原锁。
真正改变子项目位置仍拒绝；缺少锁定源中的新版文件不借用另一来源。移开来源后旧入口仍返回 1。
原地升级另用空 PATH 检查缺件、状态不兼容、配置冲突和切换失败。旧路径仍能运行，保留检查点、现场配置和用户文件。

在双层 `versions` 索引里把 suite 从 1.0.0 升到 1.1.0，替换同一路径的 stamp@3.0.0。原实现有缓存时报错，移开缓存则会换件并改锁。
`98921bc` 后两种情况都拒绝，改变别名、加减中间层、迁移同名目录源也不会漏检。冻结恢复后旧入口仍输出 1。恢复原件并另选异址的同名项目可升级，输出 2；再把 stamp 升到 3.1.0，升级后的入口输出 5。

## 同一项目交付整包和单独的库

- 在源码版执行 `node tests/distribution/node-library.integration.ts` 和 `node tests/distribution/plugin-package.integration.ts`。改前整包能读取生成资源，仅选模块时报 ENOENT；引用手写类型的生成声明在两种包中都报 TS2307。改后移开来源，整包和单独的库都可读资源、导入模块、严格类型检查。混合包动作计数 `abcd` 得到 4。
- 只选模块时不带根 JR 清单，也不解析未选的 JR 动作。资源生成器取得指定的试版号。类型输出按相对 rootDir 的位置补齐本地声明，不复制第三方类型。
- 集成到包含上述更改的独立副本后重新构建，给 `node tests/distribution/node-library.integration.ts "$out"`、`tool-actions.integration.ts`、`bootstrap.integration.ts` 传入这份制品，均通过。
- 另以源码执行 distribution 下的 package-policy、resources、dev-binding-build、optional-plugin、artifact-version 和 installation 下的 environment 专项，均通过。

复核再发现两种回归：Schema 的内部引用被当成清单引用，手写声明和资源映射落在同一路径时报 EEXIST。改用 DSL 现有展开器点查资源和必要的版本。声明相同复用，不同则拒绝且不生成归档。用根级合并引用资源，未选动作指向缺失文件，试版覆盖不存在的版本引用，制包仍成功。

## 合并复验

在 `0d7ec0c` 重新从默认开发环境构建两轮，再准备 Magpie、Mihomo、System One。运行 `bun run gate --all --plugin extensions/magpie --plugin extensions/mihomo --plugin extensions/system-one`，14 项均通过。未跳过检查。

用真实离线 pnpm 11.9.0 运行上述 Node 库专项（源码和第二轮 CLI）、插件包专项与 `node tests/service/embed-runtime.integration.ts`。包外 JS/TS、三种环境、取消、关闭和原单续查均通过。
第二轮另复跑 bootstrap、tool-actions、project-delivery、management-author、attachment-delivery 和本地发行专项。重做本机候选，三份附件摘要一致；分别从 ZIP 与单包安装、失败后保留旧版的检查均通过。

在同一独立检出重跑 Mihomo 集成、用第二轮目录重跑 System One 消费专项。模拟摘要、观测和测量、Magpie 包导入、缺席可选依赖的两种合成调用全部通过。
