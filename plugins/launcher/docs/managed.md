# 用受管入口选择 JR 宿主

同一部署的 `jr` 可按项目启动不同的本机安装，`global-jr` 默认启动该部署的默认版。`jr-admin` 独立管理这些安装。
只想用一份指定的 JR，直接调用[普通包](../../../docs/composition/tools.md#使用项目安装的-jr)、源码或单文件即可。它们不读取受管选择，也不提供下面的受管参数。

## 找到部署

使用 Node.js 24.18+。先取得可信的独立部署目录；从源码制备见[部署受管入口](../../../docs/development/build.md#部署受管入口)。
部署根与项目、`JR_HOME` 分开，只有受信用户能写入。下例用 Bash，把 `deploy` 换成部署的绝对路径，后续都用这三个入口：

```bash
deploy=/absolute/path/to/managed
admin="$deploy/bin/jr-admin"
jr="$deploy/bin/jr"
global="$deploy/bin/global-jr"
"$admin" status
```

核对 `dir`。首次部署 `hosts` 为空，先[准备候选](#准备候选)；已有安装时查 `hosts[].ok`、集合 `revision` 和默认 `pointer.id`，可直接[从项目子目录核对选版](#从项目子目录核对选版)。
`status` 只核查已加入的安装，未加入的候选要保留 `prepare` 返回的 `id`。出现错误或 `pending: true` 时先[核查现场](#中断和重备)。

## 准备候选

准备系统 tar 和 pnpm 11.9.0。**用可信的 PATH 运行 `prepare`**：即使用绝对路径调用 `jr-admin`，它仍从调用者的 PATH 查找 pnpm 可执行文件。只保留可信的绝对目录，排除当前目录和项目的 `node_modules/.bin`。准备会离线安装依赖并执行候选的自检，只对已获准执行的包和依赖操作。

- `archive`：受信的 `just-run` 普通 Node 包 `.tgz` 的绝对路径，含 `bin/jr.js` 和 `bin/global-jr.js`。不能传发行 ZIP 或单文件。
- `sri`：独立核实的原包 SHA-512 SRI（`sha512-` 加 Base64）。项目锁只供匹配。不要把未知包自己附带的摘要当作信任依据。
- `store`、`cache`：已备齐该包生产依赖和平台依赖的 pnpm 存储、元数据缓存的可写副本路径。缺件先补齐再试。

```bash
"$admin" prepare "$archive" --integrity "$sri" --store "$store" --cache "$cache"
```

来源默认是 `file:` 加原包绝对路径。若从备份恢复或按已核实的其他来源准备，追加 `--source "$source"` 指明原来源，例如 `file:/srv/packages/just-run.tgz`。它不下载文件；不要传凭据。

核对输出的 `source`、`integrity`、`version`、安装根 `root` 和 `bins`。`id` 还区分冻结锁和安装内容的摘要，**同版不一定是同一安装**。保存完整 `id` 并赋给 `candidate`，首装中断时用它核对原目标。
选一个独立的空目录作为 `lab`，先试候选；此时其他调用不会自动选它。

```bash
"$global" --jr-try "$candidate" --jr-home "$lab" --jr-explain
"$global" --jr-try "$candidate" --jr-home "$lab" check
```

第一条只解释，应见 `reason: trial`；第二条实际启动，应见 `ok: true`，`jr` 和 `entry` 与候选版本、全局 bin 一致。

## 预览并加入

把 `project` 设为要评估的已有项目目录或其子目录，`root` 设为要检查的全局环境目录。首次加入必须同时指定初始默认版：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root"
```

`add`、`switch` 和 `rollback` 不带 `--confirm` 时都只预览。可重复传 `--project` 和 `--home`。
不传项目就不评估任何项目；省略 Home 才取 `JR_HOME` 或默认的 `~/.jr`。这些参数限定**检查范围**，共用部署的其他目录和 Home 也会受影响。

1. 看 `changed`、`target` 和 `writes`。首次发布默认引用 `default.json` 和集合 `catalog.json`；已加入同一安装时无需再写。
2. 对照 `projects` 和 `homes` 的 `before`、`after`，查宿主身份、入口、命令来源和 `providers` 中的兼容要求。核对 `links` 中的[固定、跟随与直达入口](../../install/docs/commands.md#让短命令跟随默认版)。
3. 查看 `unassessed`。预览是静态判断，不探活服务，也不能证明某个动作可执行。遇到冲突、未知或未评估的重要调用方，先补查；不要把拿到 `token` 当成通过。取消时停在这里。

取得本次改动授权后，把**这次**返回的 `token` 赋给 `token`，用相同参数确认。下面是首次加入：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root" --confirm "$token"
"$admin" status
```

有变化时确认结果应为 `applied: true`。对照 `published` 和 `status` 的修订及默认身份。重验失败时重新预览并审阅差异。

**以后只增加可选安装**：重新准备、试用，把 `candidate` 换成新身份。去掉 `--initial`，先运行下列第一条，审阅后用新 `token` 执行第二条。

```bash
"$admin" add "$candidate" --project "$project" --home "$root"
"$admin" add "$candidate" --project "$project" --home "$root" --confirm "$token"
```

这次只更新集合。例如无锁项目声明 `^0.2.0`，最高匹配版从 `0.2.7` 变为 `0.2.8`，确认加入后即改选；若最高版对应多个安装，可能变为歧义。**回退默认版不会撤销加入。**

## 从项目子目录核对选版

在项目的子目录执行。用独立空 Home `lab` 做全局自检，避免自定义全局命令遮住 `check`：

```bash
"$jr" --jr-explain
"$global" --jr-home "$lab" --jr-explain
"$global" --jr-home "$lab" check
```

解释只输出拟用的 `host`、`entry`、调用环境 `call`、选择原因 `reason` 和依据 `evidence` 等，不执行目标命令。
后两条核对的是**全局**入口。验证项目执行时，用第一条相同的环境去掉 `--jr-explain`，运行项目实际提供的命令。

受管 `jr` 从工作目录向上查最近的 `jr.yaml`。子目录只有 `package.json` 不另立 JR 项目。
只看与 `jr.yaml` 同目录的 `package.json` 在 `dependencies` 或 `devDependencies` 直接声明的 `just-run`。

| 条件 | 选择 |
| --- | --- |
| 有适用的 pnpm 锁 | `locked`：按当前成员的精确版本、原包完整性和锁能证明的来源唯一匹配。锁未给来源时，版本和摘要也必须唯一命中。工作区不借用其他成员的解析 |
| 有声明且确认无锁 | `range`：从集合取唯一的最高 SemVer 匹配版；要选预发布版，范围须明确包含它 |
| 没有直接声明、没有项目或命中全局根及其别名 | `default`：选默认版。没有直接声明就不查锁 |
| 受管 `global-jr` | `default`：跳过项目选版，按全局环境找命令 |

锁损坏、缺成员、声明不符、无匹配、歧义或安装核验失败都会停止。核对当前成员的声明和锁；本地压缩包的 `file:` 来源要与准备时的绝对路径一致。选版不运行项目里的 bin、pnpm 或安装钩子。

坏项目中可用上面的 `global-jr` 自检绕行。`jr` 即便用了默认宿主，仍按[最近项目找命令](../README.md#确认用的是哪一份-jr)，缺命令不回退。`global-jr run` 或 `--in` 仍可[操作项目](../../../docs/composition/tools.md#选择操作范围)。

## 按次指定版本和环境

两个受管入口都只解析开头连续的 `--jr-` 参数。遇到命令、其他选项或 `--` 即停止解析，后续参数交给宿主。

- `--jr-version` 接已加入的安装身份或唯一精确版本；`--jr-try` 接准备好的候选身份。两者互斥，均跳过项目选版，保留原来的命令查找规则。
- `--jr-home` 选择这次的 `JR_HOME`，`--jr-cwd` 选择工作目录。省略时沿用调用环境。`--in` 选操作对象，普通 [`--version`](../../install/docs/releases.md#临时试用) 选发行依赖。
- `--jr-explain` 只解释；`--jr-follow` 只用于[新建短命令](../../install/docs/commands.md#让短命令跟随默认版)。

例如，把 `dev` 设为 `status` 中已加入的安装身份，`candidate` 设为待试身份，`project` 和 `lab` 用绝对路径。以下 Bash 会话函数只简写普通参数：

```bash
jr-dev() { "$jr" --jr-version "$dev" --jr-home "$lab" --jr-cwd "$project" "$@"; }
jr-try() { "$jr" --jr-try "$candidate" --jr-home "$lab" --jr-cwd "$project" "$@"; }
jr-dev --jr-explain
jr-try --jr-explain
```

应分别看到 `explicit` 和 `trial`。在受信的[笔记项目](../../../examples/command-tree/README.md)可用 `jr-try notes count "Quick start"` 核对结果 `11`。函数不会发现源码或准备依赖。执行仍须满足所选路径的[宿主要求](../../../docs/composition/manifest.md#核对-jr-宿主版本)，不兼容时不会重选。

## 切换与回退默认版

把 `candidate` 设为已加入的目标身份。沿用[预览与确认规则](#预览并加入)，每组第一条只读，核对后再把它的 `token` 交给第二条。

```bash
"$admin" switch "$candidate" --project "$project" --home "$root"
"$admin" switch "$candidate" --project "$project" --home "$root" --confirm "$token"
```

只改 `default.json`，保留旧安装和前值 `pointer.previous`。共用部署的受管全局入口、未指定宿主的默认调用和显式跟随的短命令转向新版。集合不变时，按锁或范围选中的宿主不变。

要恢复上次的默认身份，先查 `status`，确认 `previous` 正是所需安装且仍可用。回退无需指定目标，必须重新预览：

```bash
"$admin" rollback --project "$project" --home "$root"
"$admin" rollback --project "$project" --home "$root" --confirm "$token"
```

回退也产生新修订，只保留一步前值。两种操作后都要查 `status`，在新终端按同一部署、项目和 Home [复验实际入口](#从项目子目录核对选版)。旧终端函数、PATH 和固定链接可能仍指向旧版。

这里不提供换绑全局发行版、迁移旧链接或变更服务来源的联合操作。切换不会改写声明、依赖锁或链接，也不改变[具名实例](../../service/docs/operations/instances.md)的全局发行绑定，不重启实例。

## 中断和重备

中断后用部署的绝对路径运行 `"$admin" status`，对照预览记录和原修订，核对默认身份、前值、集合、`pending` 和 `errors`。不要重放旧确认。若已发布，按新状态复验；确需撤回默认变更才[回退](#切换与回退默认版)。

**首装只写出了默认引用**：若部署根缺少 `catalog.json`，且 `default.json` 仅含初始的 `id` 和 `revision`，先核对 `id` 与首装时保存的 `candidate` 完全一致，记下原修订。确认没有未完成标记或其他异常后，沿用原项目和 Home，重新预览：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root"
```

确认目标未变、`writes` 只列出 `catalog.json`，再把**新预览**的 `token` 赋给 `token`，执行：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root" --confirm "$token"
"$admin" status
```

重验通过后只补集合。核对 `hosts` 中该安装的 `ok: true`，以及 `pointer.id`、`pointer.revision` 均与中断时一致。目标不符、含 `previous` 等额外字段、仍有未完成标记或其他状态不明时，保留现场和备份，不要改写默认引用或删除标记。

启动只复核命中安装的冻结锁、清单、双入口等静态材料，不逐个核验所有模块。保留受信原包、独立摘要、来源、冻结锁、依赖存储和元数据缓存。已有安装能启动不代表能在空存储恢复。

例如同一身份的安装已损坏，重复准备不会覆盖它。保留原目录，从可信源码**另建部署**，按[新目录](#找到部署)重设三个入口。
重新[准备候选](#准备候选)，原包位置变化时传原 `--source`。对照旧身份与锁摘要，重新试用、预览并确认初始默认版。核对所有调用方前保留旧件；另建部署不会重定向原链接。
