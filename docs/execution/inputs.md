# 选择请求和文件的输入方式

先区分[调用动作的请求](requests.md#单次调用)、单个动作的业务输入和附件字节。路径相同，读取内容的方式取决于命令和参数位置。

## 路径与标准输入

`run`、`preview` 和 `batch submit` 按参数位置区分请求文档和字符串。插件命令对 `-` 的约定见各自的帮助。

| 写法 | 调用方读到什么 |
| --- | --- |
| `global-jr run -` | 从 stdin 读一份带 `run` 或 `tasks` 的请求文档 |
| `global-jr run count -` | 把单个字符 `-` 传给接收字符串的 `count`，不读 stdin |
| `batch submit --inputs` 的槽位中有 `{$file: '-'}` | 从 stdin 读附件字节，请求本身须来自文件 |

JR 的[标准输入请求](requests.md#文件格式)用 UTF-8 编码，按字节计最多 1 MiB，零字节不是文档。一次调用只能有一个 stdin 读者。能预先判定的冲突在打开流前拒绝；读完 stdin 文档才发现内部字段还要读流时，拒绝第二次读取。文件字段要引用名为 `-` 的文件，写 `./-`。

在[加法项目](requests.md#准备加法动作)目录中用 PowerShell 直接传一份请求。单引号让 `$sum` 按原文传入，运行结果为 `[{"id":"default","result":9}]`：

```powershell
'run: {$sum: {a: 7, b: 2}}' | global-jr run -
```

`preview` 和 `run` 把动作名后的 `--help` 当字符串。`batch submit` 仍会解析选项；要传字面量，用[托管命令的分隔符](../hosting/batches.md#根据回执继续)。

## 相对路径

JR 从调用目录查找请求文件。补传附件时，文件中的 `$file` 相对请求文件所在目录，标准输入中的 `$file` 相对调用目录。指定 `baseDir` 时，先从对应目录定位 `baseDir`，再定位附件。

业务字符串按原值传递。插件命令可用[调用上下文](../../plugins/cli/README.md#读取调用上下文)选择路径基准；服务侧路径由目标动作解释。

## 托管附件

假设服务的 `show` 动作声明了槽位 `/src` 并接受 `{sha256, size}`。将下列请求保存为 `jobs/request.yaml`：

```yaml
run:
  $show:
    src: {$file: {baseDir: media, path: a.png}}
```

`batch submit` 只在展开后可到达的调用槽位解释 `$file`。本例的 `baseDir` 只影响这一项，读取 `jobs/media/a.png`；改写为 `{$file: a.png}` 则读取 `jobs/a.png`。普通业务对象里的同名字段仍是数据。

按[传入文件与取件](../hosting/files.md#传入文件与取件)核准实际路径和目标服务后，才可用 `--inputs` 补件。服务已有可用的内容引用时直接传值。
