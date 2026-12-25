# 核对和写回项目版本

构建工具的 `version` 函数让作者显式选择同版组件和跟随更新的依赖。它不按版本值搜索项目，也不修改未列出的独立插件版本。联动选择的理由见[版本联动决策](../records/decisions/261225-resolve-linked-versions-for-release.md)。

将[随版构建插件](../../plugins/README.md#组合随版工具动作)绑定为 `builder`，在请求中调用 `builder.version`。动作也可从源码入口 `plugins/build/version.ts` 以 `async version(input)` 调用。输入对象：

| 字段 | 含义 |
| --- | --- |
| `project` | 项目目录，按调用进程工作目录解析；根目录必须有 `jr.yaml` |
| `version` | 可选的精确 SemVer 目标；省略时使用根项目当前版本 |
| `sameVersion` | 可选的项目内相对路径数组，列出同版 `package.json` 或 `jr.yaml` |
| `dependencies` | 可选的包名到项目内 `package.json` 相对路径数组的映射；每个文件须声明该依赖 |
| `write` | 可选布尔值；仅 `true` 且指定 `version` 时写回 |

根项目和 `sameVersion` 中的 `jr.yaml` 都支持两种版本来源：

- 直接声明（如 `version: 1.2.3`）：写回该清单的 `version`，不自动修改同目录的 `package.json`。
- 引用 `version: ./package.json#/version`：写回**该清单同目录**的 `package.json`，保留引用。若又显式列出同一个包文件，同一字段只改一次。

所选路径用 `/` 分隔，只能指向项目内普通文件，不接受越界或符号链接。文件须为有效 UTF-8；版本和引用必须是单行字符串，不支持 YAML 锚点、别名或显式标签。写回只改点名字段，不重排文件。指定包名在 `dependencies`、`devDependencies`、`peerDependencies`、`optionalDependencies` 中出现时均纳入。

- 不指定 `version`：核对所有选择的版本和依赖声明与根版本逐字相同，包含 SemVer 构建标识（`+` 后的部分）；漂移时报错。此处核对的是源码声明，不检查实际安装的包。
- 指定 `version`，不写回：预查所有目标并返回目标版本，不要求现有版本相等，也不改源码。调用方可把返回的 `version` 交给支持临时版本的构建步骤；此函数不修改制品或构建参数。
- 指定 `version` 且 `write: true`：预查全部目标，再仅将所选字段替换为目标精确版本。独立插件自己的 `version` 不因依赖更新而改变。成功返回 `{version}`；失败抛异常。

写回使用同目录临时文件与备份，预查或暂存失败不会修改目标；替换中途失败时尝试回滚。多文件替换不是文件系统事务：进程中断、并发写入或回滚失败时可能需要人工检查；回滚失败保留备份并报错。应在受信项目的独占工作区操作，先保留需要恢复的数据。此动作不更新锁文件、提交源码或发布制品。

## 普通项目示例

工具项目已将随版构建插件绑定为 `builder`，并有 `./demo/jr.yaml`：

```yaml
name: demo
version: 1.2.3
```

同一 `demo` 目录下，`lib/package.json` 声明 `{"name":"demo-lib","version":"1.2.3"}`，`plugin/package.json` 声明 `{"name":"demo-plugin","version":"0.4.0","dependencies":{"demo-lib":"1.2.3"}}`。在工具项目中保存 `check-demo-versions.yaml`：

```yaml
run:
  $builder.version:
    project: ./demo
    sameVersion: [lib/package.json]
    dependencies:
      demo-lib: [plugin/package.json]
```

在工具项目目录运行 `global-jr run check-demo-versions.yaml`。成功回执的动作结果为 `{version: "1.2.3"}`，插件的独立版本 `0.4.0` 不参与同版核对。将某个所选依赖改为 `^1.2.3` 后再执行会因漂移失败。

试构建时可在动作输入增加 `version: 1.3.0`，回执返回该目标而不写源码。将它传给 `builder.build` 的 `version` 可试构建根项目；若[只给插件制包并跟随库版本](package.md#临时指定版本与跟随依赖)，应传 `dependencies: {demo-lib: "1.3.0"}`，不要把库版本当作插件的 `version`。

正式定版时，在确认这些文件可修改后再增加 `write: true`：根版本、`lib` 版本和插件依赖变为 `1.3.0`，插件自身版本不变。之后去掉这两个字段重新核对。此动作不自动接续构建或提交。
