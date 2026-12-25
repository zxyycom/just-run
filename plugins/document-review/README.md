# Document Review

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

## 读取结果

`unreachable` 列出从任一入口都无法到达的文件绝对路径。两页互相引用，但都没有从入口接入时，两页都会列出。

`pages` 按文件首次出现的顺序返回：

- `links`：沿正文行内链接发现的路径。
- `length`、`lines`、`longest`：全页字符数、行数、最长区段。任一超限时 `large` 为真。
- `line`、`paragraph`：正文行和段落的最长值及超限位置。

这些结果供人工审阅。阈值和显示方式由调用方决定。
