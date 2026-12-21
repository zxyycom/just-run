# 选择请求和文件的输入方式

先区分[调用动作的请求](requests.md#单次调用)、单个动作的业务输入和附件字节。路径相同，读取内容的方式取决于命令和参数位置。

## 路径与标准输入

`run`、`preview` 和 `batch submit` 都按位置区分请求文档和字符串。其他命令还要看输入声明：

| 写法 | 调用方读到什么 |
| --- | --- |
| `global-jr run -` | 从 stdin 读一份带 `run` 或 `tasks` 的请求文档 |
| `global-jr run count -` | 把单个字符 `-` 传给接收字符串的 `count`，不读 stdin |
| [`input: file` 命令](../../plugins/cli/README.md#用文件或标准输入调用动作)的文档参数为 `-` | 从 stdin 读动作输入，不套请求外层 |
| [`inputFields`](../../plugins/cli/README.md#声明输入字段) 中 `text` 或 `file` 字段为 `-` | 分别读取 UTF-8 文本或原始字节，允许空文本或零字节文件 |
| `batch submit --inputs` 的槽位中有 `{$file: '-'}` | 从 stdin 读附件字节，请求本身须来自文件 |

[标准输入文档](requests.md#文件格式)用 UTF-8 编码，按字节计最多 1 MiB，零字节不是文档。一次调用只能有一个 stdin 读者。能预先判定的冲突在打开流前拒绝；读完 stdin 文档才发现内部字段还要读流时，拒绝第二次读取。文件字段要引用名为 `-` 的文件，写 `./-`。

在[加法项目](requests.md#准备加法动作)目录中用 PowerShell 直接传一份请求。单引号让 `$sum` 按原文传入，运行结果为 `[{"id":"default","result":9}]`：

```powershell
'run: {$sum: {a: 7, b: 2}}' | global-jr run -
```

`preview` 和 `run` 把动作名后的 `--help` 当字符串。`batch submit` 仍会解析选项；要传字面量，用[托管命令的分隔符](../hosting/batches.md#根据回执继续)。

## 相对路径

请求文件名、直接参数、选项和 stdin 文档中的路径默认以调用目录为准。从文件读文档时，JR 以文档所在目录解析其中声明的路径。普通业务字符串按原值传递；服务侧路径按目标动作约定的根目录解释。

结构化命令声明 `baseDir: directory` 时，先相对该值的来源定位目录。文档内的 `baseDir` 只影响文档字段；命令行显式提供的 `baseDir` 覆盖文档值，也适用于命令行路径字段。

## 托管附件

假设服务的 `show` 动作声明了槽位 `/src` 并接受 `{sha256, size}`。将下列请求保存为 `jobs/request.yaml`：

```yaml
run:
  $show:
    src: {$file: {baseDir: media, path: a.png}}
```

`batch submit` 只在展开后可到达的调用槽位解释 `$file`。本例的 `baseDir` 只影响这一项，读取 `jobs/media/a.png`；改写为 `{$file: a.png}` 则读取 `jobs/a.png`。普通业务对象里的同名字段仍是数据。

按[传入文件与取件](../hosting/files.md#传入文件与取件)核准实际路径和目标服务后，才可用 `--inputs` 补件。服务已有可用的内容引用时直接传值。
