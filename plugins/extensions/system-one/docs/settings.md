# System One 设置与通道授权

要用单次命令发送或刷新，先[选择默认通道](#选择默认通道)。要指定素材目录、快照或统计库，见[受信本机设置](#受信本机设置)。返回[命令与请求](../README.md)。

## 选择默认通道

单次命令按需选择绑定并分别核对授权。离线查询和检查无需通道。JR 请求则[显式传入发送动作](../README.md#在-jr-项目中复用)。

| 命令 | 何时读取 | 动作契约 |
| --- | --- | --- |
| `run` | 题目和附件检查通过后读 `via` | 接收[已编码请求](../resources/schemas/transport.schema.json)，返回[含 answers 的响应](../resources/schemas/transport-result.schema.json)。发送动作名不能含空白或 `$` |
| `models --refresh` | 本地型号查询成功后读 `refresh` | 接收 `{}`，结果放在输出的 `refresh` 字段 |

### 授权 Magpie 动作

以 Magpie 为例，准备完整 JR、pnpm 11.9.0、tar 和 Magpie 插件包。即使用独立 System One 命令，也要将动作接入其进程使用的全局 JR 项目（绝对路径 `JR_HOME`，默认 `~/.jr`）：

```powershell
global-jr add ./magpie.tgz
global-jr deps magpie
```

确认全局项目的 `magpie` 依赖在 `entries` 中公开了 `native` 和 `refresh`。若用了其他别名，相应修改下面的动作名。

将需要的授权条目合并到用户文件 `~/.config/jr/settings/.providers.yaml` 的 `providers` 映射：

```yaml
providers:
  send:
    use: action
    with: {action: magpie.native}
    allow: [{plugin: '@just-run/system-one', profile: default, field: via}]
  update:
    use: action
    with: {action: magpie.refresh}
    allow: [{plugin: '@just-run/system-one', profile: default, field: refresh}]
```

在 `~/.config/jr/settings/@just-run/system-one/settings.yaml` 中选择绑定名：

```yaml
via: send
refresh: update
```

这里 `send` 是绑定名，授权表里的 `magpie.native` 是动作名，`run` 成功结果中的 `via` 是 `$magpie.native`。

也可用受信的全局动作选择绑定。例如全局项目的 `chooseChannel` 动作返回字符串 `send` 时，把上面的 `via: send` 换成 `via: {$chooseChannel: {}}`。返回值是授权表里的绑定名，不能直接指定发送动作。

## 受信本机设置

命令和 JR 动作按阶段读取下表中的字段。用户层覆盖全局层，已映射的环境变量（含空值）优先，目录层不参与。字段可填字符串或[单个动作](#选择默认通道)。只用受信的全局项目和设置文件，取值可能执行本地代码。

| 字段 | 环境变量 | 用途 |
| --- | --- | --- |
| `via` | — | [默认发送通道](#选择默认通道)的绑定名 |
| `refresh` | — | 刷新动作的绑定名 |
| `mediaRoot` | `SYSTEM_ONE_MEDIA_ROOT` | 素材目录绝对路径 |
| `modelsSnapshot` | `SYSTEM_ONE_MODELS_SNAPSHOT` | 模型参数快照绝对路径 |
| `aaSnapshot` | `SYSTEM_ONE_AA_SNAPSHOT` | AA 快照绝对路径 |
| `metricsDb` | `SYSTEM_ONE_METRICS_DB` | SQLite 统计库绝对路径 |
| `metricsDisabled` | `SYSTEM_ONE_METRICS_DISABLED` | 字符串 `1` 暂停统计，其他值不暂停 |

只换 `JR_HOME` 不能隔离用户设置。[试读快照](snapshots.md)时，请同时隔离两层：

- 用户：`~/.config/jr/settings/@just-run/system-one/settings.yaml`。
- 全局：`$JR_HOME/settings/@just-run/system-one/settings.yaml`。

快照环境变量设为空字符串会遮住下层路径，插件按未配置处理。移除变量才会重新采用设置文件的值。

同层显式字段优先于 `settings.jr/*.yaml` 的结果。一份请求可提供多个字段。
例如 `models baseten/bison-1` 先读 `modelsSnapshot`，再读 `aaSnapshot`。加 `--refresh` 时，查询成功后另读 `refresh`。

- `load: first`（默认）在本次操作内复用首次成功的结果，分步读取只执行一遍请求。
- `load: each` 在每次需要时重新执行。

`run` 只在读取附件时需要 `mediaRoot`，尝试发送后才选择统计目标。停记或指定 `onAttempt` 时跳过 `metricsDb`；显式查询 `metrics` 仍会读取统计库路径。

例如，在已接入 System One 的项目根设置素材目录，再核对来源：

```powershell
global-jr settings set system-one mediaRoot /absolute/media --scope user --in .
global-jr settings explain system-one --in .
```

`explain` 不执行取值动作。有 `requests` 时，`values` 和 `sources` 只是暂定结果。快照是否可用还须用对应查询命令验证。
