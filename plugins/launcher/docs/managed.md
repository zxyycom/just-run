# 用受管入口选择 JR 宿主

同一部署的 `jr` 可按项目启动不同的本机安装，`global-jr` 默认启动该部署的默认版。用 `jr-admin` [加入可选安装](#预览并加入)或[切换与回退默认版](#切换与回退默认版)。

## 找到部署

按项目选版需要包含 `bin/jr-admin` 的独立部署目录。已有部署时，确认它的绝对路径；自行制备时，按[部署受管入口](../../../docs/development/build.md#部署受管入口)从源码构建。

发行安装器和 ZIP 提供固定版本。直接运行单文件、[普通包](../../../docs/composition/tools.md#使用项目安装的-jr)或源码时，宿主也固定。下文的受管参数只适用于部署目录里的入口。

使用 Node.js 24.18+ 和可信的 PATH。部署根与项目、`JR_HOME` 分开，只有受信用户能写入。下例用 Bash，把 `deploy` 换成部署的绝对路径，后续都用这三个入口：

```bash
deploy=/absolute/path/to/managed
admin="$deploy/bin/jr-admin"
jr="$deploy/bin/jr"
global="$deploy/bin/global-jr"
"$admin" status
```

确认 `dir` 指向目标部署。`errors` 有内容时先[核查现场](#中断和重备)。`hosts` 只列已加入的安装：

- **已有安装**：在 `ok: true` 的条目中查 `version`。核对集合修订 `revision`、默认身份 `pointer.id` 和引用修订 `pointer.revision`，再[验证选版](#从项目子目录核对选版)。
- **空白部署**：先[准备候选](#准备候选)，再[确认加入并设置初始默认版](#预览并加入)。

用 `"$admin" --help` 看命令列表，或用 `"$admin" add --help` 查单个命令。

## 从项目子目录核对选版

在项目子目录执行。先把 `lab` 设为独立空目录的绝对路径，只用于全局自检，以免自定义全局命令遮住 `check`：

```bash
"$jr" --jr-explain
"$global" --jr-home "$lab" --jr-explain
"$global" --jr-home "$lab" check
```

解释列出部署默认版 `defaultVersion`（已设置时）、拟用的 `host`、`entry`、调用环境 `call`、选择原因 `reason` 和依据 `evidence`，不执行目标命令。
后两条核对的是**全局**入口。验证项目执行时，用第一条相同的环境去掉 `--jr-explain`，运行项目实际提供的命令。

未[按次指定宿主](#按次指定版本和环境)时，受管 `jr` 向上找最近的 `jr.yaml`，只看同目录 `package.json` 的 `dependencies` 或 `devDependencies` 直接声明的 `just-run`。

| 条件 | 选择 |
| --- | --- |
| 有直接声明和适用的 pnpm 锁 | `locked`：按当前成员的精确版本、原包完整性和锁能证明的来源唯一匹配。锁未给来源时，版本和摘要也必须唯一命中。工作区不借用其他成员的解析 |
| 直接声明 SemVer 版本或范围且确认无锁 | `range`：从集合取唯一的最高匹配版；要选预发布版，范围须明确包含它 |
| 没有直接声明、没有项目或命中全局根及其别名 | `default`：选默认版。没有直接声明就不查锁 |
| 受管 `global-jr` | `default`：跳过项目选版，按全局环境找命令 |

选版和解释都离线进行，不运行项目里的 bin、pnpm 或安装钩子。要求不匹配、选择有歧义或安装核验失败时停止。

有直接声明时，坏锁、缺成员或规格不符都不能当作无锁。本地压缩包的 `file:` 声明必须有锁，解析出的路径须匹配准备时记录的来源。

坏项目中可用上面的 `global-jr` 自检绕行。`jr` 即便用了默认宿主，仍按[最近项目找命令](../README.md#确认用的是哪一份-jr)，缺命令不回退。`global-jr run` 或 `--in` 仍可[操作项目](../../../docs/composition/tools.md#选择操作范围)。

### 用两个项目试选版

假设已加入 `0.2.0` 和 `0.3.0` 各一份。把 `notes` 设为[笔记示例](../../../examples/command-tree/README.md)的绝对路径，在工作区外的新目录运行。用上文的 `jr` 和 `lab`，在同一终端执行：

```bash
for version in 0.2.0 0.3.0; do
  mkdir "$version" || break
  cp -R "$notes/." "$version/" || break
  printf '{"dependencies":{"just-run":"%s"}}\n' "$version" > "$version/package.json" || break
  mkdir "$version/sub" || break
  (
    cd "$version/sub" || exit 1
    "$jr" --jr-home "$lab" --jr-explain || exit 1
    "$jr" --jr-home "$lab" notes count "Quick start"
  ) || break
done
```

两个项目都没有锁，`reason` 应为 `range`。核对 `host.version` 分别为 `0.2.0`、`0.3.0`，两次计数都是 `11`。切换默认版后，回到两个子目录重复最后两条命令，项目选版应保持不变。

## 准备候选

准备系统 tar 和 pnpm 11.9.0。`prepare` 会离线安装依赖并执行候选的自检，只对已获准执行的包和依赖操作。

**先核对 PATH**。即使指定 `jr-admin` 的绝对路径，仍会从 PATH 查找 pnpm。只保留可信的绝对目录，排除当前目录和项目的 `node_modules/.bin`。

- `archive`：受信的 `just-run` 普通 Node 包 `.tgz` 的绝对路径，含 `bin/jr.js` 和 `bin/global-jr.js`。不能传发行 ZIP 或单文件。
- `sri`：独立核实的原包 SHA-512 SRI（`sha512-` 加 Base64）。项目锁只供匹配。不要把未知包自己附带的摘要当作信任依据。
- `store`、`cache`：已备齐该包生产依赖和平台依赖的 pnpm 存储、元数据缓存的可写副本路径。缺件先补齐再试。

```bash
"$admin" prepare "$archive" --integrity "$sri" --store "$store" --cache "$cache"
```

来源默认是 `file:` 加原包绝对路径。若从备份恢复或按已核实的其他来源准备，追加 `--source "$source"` 指明原来源，例如 `file:/srv/packages/just-run.tgz`。它不下载文件；不要传凭据。

核对输出的 `source`、`integrity`、`version`、安装根 `root` 和 `bins`。`id` 还计入冻结锁和静态文件摘要，**同版不一定是同一安装**。保存完整 `id` 并赋给 `candidate`，首装中断时用它核对原目标。
把 `lab` 设为独立空目录的绝对路径，先试候选；新候选尚未加入，其他调用不会自动选它。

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
不传项目就不评估任何项目；省略 Home 才取 `JR_HOME` 或默认的 `~/.jr`。这些参数只限定**检查范围**。项目和 Home 都是只读的，共用部署的其他调用方也可能改选宿主。

1. 看 `changed`、`target` 和 `writes`。首次加入先写默认引用 `default.json`，再发布集合 `catalog.json`。无变化时 `writes` 为空，无需确认。
2. 对照 `projects` 和 `homes` 的 `before`、`after`，查宿主身份、入口、命令来源和 `providers` 中的兼容要求。核对 `links` 中的[固定、跟随与直达入口](../../install/docs/commands.md#让短命令跟随默认版)。
3. `homes[].service.next` 只根据全局声明和锁推断启动来源。预览不探活，`online` 为 `unknown`。
4. 查看 `unassessed`。遇到冲突、未知或未评估的重要调用方，先补查。拿到 `token` 不代表动作兼容；取消时停在预览。

取得本次改动授权后，把**这次**返回的 `token` 赋给 `token`，用相同参数确认。下面是首次加入：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root" --confirm "$token"
"$admin" status
```

有变化时，`jr-admin` 取得部署独占锁，重新核对集合与默认引用的修订、安装和预览所用的项目与 Home 资料，再校验 `token`。重验失败时重新预览并审阅差异。
发布成功应见 `applied: true`，对照 `published` 和 `status` 的修订及默认身份。无变化时 `applied: false`，不写入。

### 增加可选安装

重新准备、试用，把 `candidate` 换成新身份。去掉 `--initial`，先运行第一条，审阅后用新 `token` 执行第二条。

```bash
"$admin" add "$candidate" --project "$project" --home "$root"
"$admin" add "$candidate" --project "$project" --home "$root" --confirm "$token"
```

这次只更新集合。例如无锁项目声明 `^0.2.0`，最高匹配版从 `0.2.7` 变为 `0.2.8`，确认加入后即改选；若最高版对应多个安装，可能变为歧义。**回退默认版不会撤销加入。**

## 按次指定版本和环境

两个受管入口都只解析开头连续的 `--jr-` 参数。遇到命令、其他选项或 `--` 即停止解析，后续参数交给宿主。

- `--jr-version` 接已加入的安装身份或唯一精确版本；`--jr-try` 接准备好的候选身份。两者互斥，均跳过项目选版，保留原来的命令查找规则。
- `--jr-home` 选择这次的 `JR_HOME`，`--jr-cwd` 选择工作目录。省略时沿用调用环境。`--in` 选操作对象，普通 [`--version`](../../install/docs/releases.md#临时试用) 选发行依赖。
- `--jr-explain` 只解释；`--jr-follow` 只用于[新建短命令](../../install/docs/commands.md#让短命令跟随默认版)。

例如，把 `dev` 设为 `status` 中已加入的安装身份，`candidate` 设为待试身份，`project` 和 `lab` 分别指向项目和独立空目录。可用 Bash 会话函数简写：

```bash
jr-dev() { "$jr" --jr-version "$dev" --jr-home "$lab" --jr-cwd "$project" "$@"; }
jr-try() { "$jr" --jr-try "$candidate" --jr-home "$lab" --jr-cwd "$project" "$@"; }
jr-dev --jr-explain
jr-try --jr-explain
```

应分别看到 `explicit` 和 `trial`。若 `project` 指向受信的[笔记项目](../../../examples/command-tree/README.md)，运行 `jr-try notes count "Quick start"` 应得 `11`。执行仍须满足所选路径的[宿主要求](../../../docs/composition/manifest.md#核对-jr-宿主版本)，不兼容时不会重选。

## 切换与回退默认版

`switch` 和 `rollback` **只替换本部署的 `default.json`**，保留旧安装和可选集合。

- 下次调用时，受管 `global-jr`、按 `default` 选版的 `jr` 和显式跟随的短命令使用新默认版。
- 按锁、范围或显式指定的宿主不变。固定链接和发行直链仍指向原入口。

把 `candidate` 设为已加入的目标身份，`project` 和 `root` 分别指向要检查的项目和 Home。按[预览与确认规则](#预览并加入)逐条执行，每组第一条只读。

核对 `target.id` 和影响范围。若有变化，`writes` 应只列出本部署的 `default.json`。获准后把本次返回的 `token` 赋给同名变量，再执行第二条。

```bash
"$admin" switch "$candidate" --project "$project" --home "$root"
"$admin" switch "$candidate" --project "$project" --home "$root" --confirm "$token"
```

要恢复上次的默认身份，先查 `status`，确认 `pointer.previous` 正是所需安装且仍可用。`rollback` 只取这个前值，不接受目标参数，必须重新预览：

```bash
"$admin" rollback --project "$project" --home "$root"
"$admin" rollback --project "$project" --home "$root" --confirm "$token"
```

每次发布后用 `"$admin" status` 核对：`pointer.id` 为目标，`pointer.previous` 只保留刚替换的身份，`pointer.revision` 更新，集合 `revision` 不变。即使回到原版，旧确认也已失效。

在新终端按同一部署、项目和 Home [复验实际入口](#从项目子目录核对选版)。若结果不符，先检查会话函数、PATH 和链接实际指向。

### 分别管理 Home、插件、链接和服务

切换和回退都不改 Home、插件绑定、锁或链接，也不重启服务。需要调整时，按任务选择入口：

- 仅本次换 Home 用 [`--jr-home`](#按次指定版本和环境)；要改插件，先[选择使用方](../../install/docs/dependencies.md#选择使用方)，再按需[切换发行依赖](../../install/docs/releases.md#持久切换)。
- 要让已有的源码或包短命令跟随默认版，先[核对归属并重建链接](../../install/docs/commands.md#重建旧链接)。
- 具名实例下次启动仍按该 Home 的[全局发行绑定](../../service/docs/operations/instances.md#第一次启动)选宿主。要升级实例，先[核对恢复条件](../../service/docs/operations/recovery.md#升级和回退)。

## 中断和重备

中断后用部署的绝对路径运行 `"$admin" status`，先看 `errors`，再对照预览核对集合、默认身份、前值和两项修订。若已发布，按新状态复验；确需撤回默认变更才[回退](#切换与回退默认版)。未发布时重新预览，不要重放旧确认。

**首装只写出了默认引用**时，`status` 会报引用与集合不符，受管入口无法启动。先核对部署根，满足以下条件才续办：

- `catalog.json` 缺失，`default.json` 仅含 `id` 和非空字符串 `revision`。
- `id` 与首装保存的 `candidate` 完全一致。

记下原修订，沿用原项目和 Home 重新预览：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root"
```

确认目标未变、`writes` 只列出 `catalog.json`，再把**新预览**的 `token` 赋给 `token`，执行：

```bash
"$admin" add "$candidate" --initial --project "$project" --home "$root" --confirm "$token"
"$admin" status
```

重验通过后只补集合。核对 `hosts` 中该安装的 `ok: true`，以及 `pointer.id`、`pointer.revision` 均与中断时一致。目标不符、引用含 `previous` 等额外字段或状态不明时，保留现场和备份，不要改写默认引用。

启动只复核命中安装的冻结锁、清单、双入口等静态材料，不逐个核验所有模块。保留受信原包、独立摘要、来源、冻结锁、依赖存储和元数据缓存。已有安装能启动不代表能在空存储恢复。

例如同一身份的安装已损坏，重复准备不会覆盖它。保留原目录，从可信源码**另建部署**，按[新目录](#找到部署)重设三个入口。
重新[准备候选](#准备候选)，原包位置变化时传原 `--source`。对照旧身份与锁摘要，重新试用、预览并确认初始默认版。核对所有调用方前保留旧件；另建部署不会重定向原链接。
