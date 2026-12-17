# 按场景运行示例

先[准备 jr](../docs/installation.md#运行-jr)。下面两个离线示例从 Just Run 仓库根目录运行，使用 `--config` 直接指定本地模块。

## 运行三镜头示例

[请求](shots.yaml)在 `run` 中写一次参考图、画幅和时长，再用 `variants` 给三个镜头分别写提示词。[本地配置](local.yaml)选择模拟模块。

```sh
jr preview --config examples/local.yaml examples/shots.yaml
jr run --config examples/local.yaml examples/shots.yaml
```

预览中 `wide`、`close` 都是 5 秒；`pull-back` 是 10 秒，`sources["/duration"]` 指向 `/variants/pull-back/duration`。运行得到三个模拟结果。

## 在当前进程调度

[配置](managed.yaml)共享两份 `cpu`，每次计数占一份；[请求](batch.yaml)把本批限制为一份。两项依次取得名额，结果分别为 5 和 6。

```sh
jr run --config examples/managed.yaml examples/batch.yaml
```

要让不同批次共享额度，见[嵌入运行时](../docs/plugins.md#嵌入运行时)或[托管调度器](../docs/hosting.md)。

## 组合、交付和接入工具

| 目标 | 示例与准备 |
| --- | --- |
| 在运行时传入回调实参 | [手写回调与声明生成](plugin-callbacks.md)，生成声明需要 Bun |
| 对比源码引用、本机安装与项目锁 | [发布同一工具的两个版本](project-versions.md)，需要 PowerShell 7.4+ 和 Bun |
| 让一个函数同时接受命令行参数和结构化输入 | [问候命令](../plugins/cli/README.md#用本地源码试跑)，使用随仓 CLI 插件 |
| 复用现有 Markdown 阅读工具 | [mdpeek](mdpeek/README.md)，另备工具源码和构建产物 |
| 将外部程序作为动作调用 | [Decision 查询](decision/README.md)，另备可执行文件 |
| 验证上传、提交和恢复 | [Generate 回环试跑](generate/README.md)，使用本地模拟服务 |
