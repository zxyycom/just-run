# Document Review

`review` 动作检查调用方指定的 Markdown 文件集合，从入口沿正文行内相对链接遍历，返回 `pages` 和 `unreachable`。文件和入口使用绝对路径；只读取 `files` 中的文件，入口也应列入该集合。入口可有多个，集合外的链接不会被跟踪。它不检查断链或锚点；代码块、元数据和图片不作为导航。

调用方选择文件范围与阈值。例如将插件绑定为 `docs` 后，提供请求：

```yaml
run:
  $docs.review:
    files: [/work/manual/README.md, /work/manual/topic.md]
    entries: [/work/manual/README.md]
    limits: {characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160}
```

结果的 `unreachable` 是入口无法到达的文件绝对路径。`pages` 按输入顺序列出每页字符数 `length`、行数 `lines`、最长区段 `longest`、是否超过整页或区段阈值 `large`、行内链接 `links` 和正文长行、段落的最长值与超限位置 `line`、`paragraph`。各长度是人工审阅提示，不判断质量；调用方决定如何显示和处理。
