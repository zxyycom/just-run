# 选择请求和文件的输入方式

`preview` 和 `run` 先写选项，再写一个或两个位置参数。一个参数指定[整份请求](../../dsl/docs/requests.md)的来源；两个参数分别是动作名和字符串输入。[托管提交](../../service/docs/requests/batches.md#提交新批次)也按位置区分请求和字符串，但仍会在动作名后解析选项。

## 路径与标准输入

| 写法 | JR 读取的内容 |
| --- | --- |
| `global-jr run sum.yaml` | 当前目录里的完整请求，含顶层 `run` 或 `tasks` |
| `global-jr run -` | 从标准输入读同样格式的请求 |
| `global-jr run count title.json` | 传给动作的字符串 `title.json`，不读文件 |
| `global-jr run count -` | 传给动作的单个字符 `-`，不读标准输入 |

后两行要求 `count` 接收字符串，而[笔记项目的同名动作](../../dsl/docs/requests.md#直接传字符串)接收对象。

要试字符串输入，按[本地配置说明](../../local/README.md#直接绑定模块)准备副本，在含 `examples/` 的工作目录运行 `global-jr run --config examples/local.yaml count -`，首项的 `result` 为 `1`。

只含业务数据的文件由[插件命令自行读取](../../cli/docs/inputs.md#用文件或标准输入调用动作)。插件如何解释 `-`，查该命令的帮助。

### 从管道读取请求

在[加法项目](../../dsl/docs/requests.md#准备加法动作)目录中用 PowerShell 直接传一份请求。单引号让 `$sum` 按原文传入，运行结果为 `[{"id":"default","result":9}]`：

```powershell
'run: {$sum: {a: 7, b: 2}}' | global-jr run -
```

标准输入请求须为非空 UTF-8 文档，和[请求文件](../../dsl/docs/requests.md#文件格式)一样最多 1 MiB。要读当前目录中名为 `-` 的文件，写 `./-`。

要传字面量 `--help`，本地可[直接传字符串](../../dsl/docs/requests.md#直接传字符串)，`batch submit` 用[分隔符](../../service/docs/requests/batches.md#指定输入和连接)。

## 相对路径

JR 从调用目录查找请求文件，[选择其他动作来源](../../../docs/composition/invocation.md#从目录找到入口)不会改变这个目录。[补传附件](#托管附件)时，按请求来源确定 `$file` 的基准目录：

- 请求文件：相对请求文件所在目录。
- 标准输入：相对调用目录。

指定 `baseDir` 时，先从对应目录定位 `baseDir`，再定位附件。

业务字符串按原值传递。插件命令可用[调用上下文](../../cli/docs/inputs.md#读取调用上下文)选择路径基准；服务侧路径由目标动作解释。

## 托管附件

假设服务的 `show` 动作声明了槽位 `/src` 并接受 `{sha256, size}`。将下列请求保存为 `jobs/request.yaml`：

```yaml
run:
  $show:
    src: {$file: {baseDir: media, path: a.png}}
```

`batch submit` 只在展开后可到达的[调用槽位](../../actions/docs/binding.md#嵌套调用与复用)解释 `$file`，普通业务对象里的同名字段仍是数据。

从含 `jobs/` 的目录指定 `jobs/request.yaml` 时，`baseDir` 只影响这一项，读取 `jobs/media/a.png`；改写为 `{$file: a.png}` 则读取 `jobs/a.png`。

若附件来自标准输入，把 `src` 写成 `{$file: '-'}`，请求本身须从文件读。一次调用只能有一个标准输入读者。JR 会在打开流前拒绝已知冲突；读完请求才发现内部字段还要读流时，会拒绝第二次读取。

按[传入文件与取件](../../service/docs/requests/files.md#传入文件与取件)核准实际路径和目标服务后，才可用 `--inputs` 补件。服务已有可用的内容引用时直接传值。
