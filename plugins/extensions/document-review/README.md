# 从阅读入口检查 Markdown

`review` 动作检查调用方指定的 Markdown 文件集合，从入口沿正文行内相对链接遍历，返回 `pages` 和 `unreachable`。

文件和入口使用绝对路径；只读取 `files` 中的文件，入口也应列入该集合。入口可有多个，集合外的链接不会被跟踪。代码块、元数据和图片不作为导航。断链和锚点另行检查。

调用方选择文件范围与阈值。例如将插件绑定为 `docs` 后，提供请求：

```yaml
run:
  $docs.review:
    files: [/work/manual/README.md, /work/manual/topic.md]
    entries: [/work/manual/README.md]
    limits: {characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160}
```

## 从项目清单取得阅读入口

已知入口时，直接传入上例的 `entries` 即可。若要按待审项目的 `jr.yaml` 定位入口，可在另一个项目中把 Declarations 绑定为 `query`，先单独查询：

```yaml
run:
  $query.documentation:
    files: [/work/manual/jr.yaml]
```

从返回数组中取 `status: available` 的 `entry` 组成 `review` 的 `entries`。注意两次调用的 `files` 不同：查询传清单路径，审阅传要检查的 Markdown 路径。

只定位文档不必查询 `exports.cli`。命令签名写错时，CLI 会报错，仍可单独查询入口并审阅文档。若清单本身无法解析，入口查询也会失败。

## 读取结果

`unreachable` 列出从任一入口都无法到达的文件绝对路径。两页互相引用，但都没有从入口接入时，两页都会列出。

`pages` 按文件首次出现的顺序返回：

- `links`：沿正文行内链接发现的路径。
- `length`、`lines`、`longest`：全页字符数、行数、最长标题区段。示例代码也占篇幅。任一超限时 `large` 为真。
- `line`、`paragraph`：估算正文单行和段落的可见字符数，返回最长值和超限位置。保留链接文字和行内代码，略过链接地址、页首元数据、标题、表格和围栏代码。软换行仍算同一段。

这些结果供人工审阅。阈值和显示方式由调用方决定。
