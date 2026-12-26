# 核对和写回项目版本

将[随版构建插件](../../plugins/README.md#组合随版工具动作)绑定为 `builder`。用 `builder.version` 分别指定同版组件和跟随更新的依赖。比如库与根项目同版，插件只更新对库的依赖，自身单独定版。

## 选择操作

| 目的 | 动作输入 | 成功结果 |
| --- | --- | --- |
| 核对现状 | 省略 `version` 和 `write` | 所选版本和依赖声明与根版本逐字相同（含 `+` 后的构建标识），返回根版本 |
| 预览改版 | 加 `version` | 检查所选文件和字段，允许当前版本不同，返回目标版本，源码不变 |
| 写回源码 | 同时传 `version` 和 `write: true` | 预查全部目标，再替换所选字段，返回目标版本 |

成功时返回 `{version}`，失败时报错。试构建时另把目标版本传给[构建动作](build.md#在请求中选择构建目标)。版本动作只核对源码声明；制包时由[制包动作](package.md#临时指定版本与跟随依赖)核对跟随依赖的实际安装版本。

## 选择文件和字段

`directory` 必填，指向普通目录，相对路径按调用进程的工作目录解析。根 `jr.yaml` 的版本始终入选。旧请求见[迁移说明](build.md#迁移旧请求)。

| 输入 | 选中哪些字段 |
| --- | --- |
| `sameVersion` | 列出其他同版组件的 `package.json` 或 `jr.yaml` 路径，选中各组件的 `version` |
| `dependencies` | 将包名映射到 `package.json` 路径数组，选中该包在各文件的 `dependencies`、`devDependencies`、`peerDependencies` 和 `optionalDependencies` 下的所有声明 |

根项目、同版组件和目标 `version` 均须用精确 SemVer。写回依赖时，版本范围（如 `^1.2.3`）也会换成精确版本。

`jr.yaml` 写 `version: ./package.json#/version` 时，动作读写同目录的包版本并保留引用；直接写版本号时只选中清单字段。

两组文件路径均相对 `directory`，用 `/` 分隔，只选普通文件，不能含 `..`、空路径段或符号链接。每份清单须为 UTF-8，写回前后均不得超过 1 MiB。版本、引用和依赖值用非空单行字符串；YAML 不支持锚点、别名和显式标签。

**写回前**，在受信的独占工作区备份原件。动作只改选中的字段，保留其余文本。预查或暂存失败时原件不变；替换中途失败时尝试回滚，回滚失败会报错并保留备份。中断、并发写入或清理失败后，先核对各文件再重试。锁文件更新、提交和发布由作者另行处理。

## 普通项目示例

在已绑定 `builder` 的工具项目中创建以下三个文件：

| 路径 | 内容 |
| --- | --- |
| `demo/jr.yaml` | `{name: demo, version: 1.2.3}` |
| `demo/lib/package.json` | `{"name":"demo-lib","version":"1.2.3"}` |
| `demo/plugin/package.json` | `{"name":"demo-plugin","version":"0.4.0","dependencies":{"demo-lib":"1.2.3"}}` |

将以下请求保存为 `check-demo-versions.yaml`，在工具项目根目录执行 `global-jr run check-demo-versions.yaml`：

```yaml
run:
  $builder.version:
    directory: ./demo
    sameVersion: [lib/package.json]
    dependencies:
      demo-lib: [plugin/package.json]
```

回执的 `result.version` 应为 `1.2.3`。若插件声明的是 `^1.2.3`，即使允许安装 `1.2.3`，核对也会报版本漂移。

1. 在 `directory` 同级加 `version: 1.3.0` 再运行。结果变为 `1.3.0`，三个文件保持原样。
2. 仅在获准改版后，保留目标版本并加 `write: true`。运行后核对根版本、库版本和插件的 `dependencies.demo-lib` 均为 `1.3.0`，插件自身仍是 `0.4.0`。
3. 去掉 `version` 和 `write` 后重跑原请求，确认核对通过。
