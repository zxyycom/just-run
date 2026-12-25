# 查询项目声明

在使用方的 `plugins` 中绑定本目录的 `jr.yaml`，例如取名 `query`。
动作以目标清单的绝对路径为输入。只有依赖别名或要切换版本时，先用[项目查询](../../docs/plugins/query.md)选定来源。

```yaml
run:
  $query.describe:
    file: /work/reader/jr.yaml
```

- **项目概况**：`describe` 返回项目身份、默认入口、公开入口摘要 `entries` 和阅读入口 `documentation`。
- **入口详情**：`entry` 接收 `file` 和公开名称 `name`。用 `kind: action` 或 `kind: cli` 区分同名入口；命令子路径 `path` 用字符串数组。多个匹配项返回数组。
- **批量定位文档**：`documentation` 接收清单路径数组 `files`，按输入顺序返回阅读入口，不展开命令树。缺少说明不影响其他项目；读取清单失败则请求失败。

## 阅读入口

源码项目以清单同目录的 `README.md` 为入口。构建和打包按实际资源来源记录它在交付目录中的位置。查询只读声明和已交付的资料，不执行业务模块、设置请求或资源生成器。

| `status` | 使用方式 |
| --- | --- |
| `available` | 打开 `entry` 指向的本机绝对路径 |
| `unavailable` | 项目未提供说明、交付时未包含入口或文件不可读 |
| `unknown` | 信息不足，例如旧制品缺少映射，或生成内容没有可确认的来源 |
