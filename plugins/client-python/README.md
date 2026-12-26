# JR Python 客户端

在 Python 3.11+ 的虚拟环境中，从本目录执行 `python -m pip install .`，再用 `from jr_client import Client` 导入。
构建依赖见 [pyproject.toml](pyproject.toml)。调用时只需 Python 标准库和已运行的本机 JR 服务。

连接前准备服务地址、实例身份和令牌。按手头的版本查阅服务说明：

- 完整 JR：包在 `clients/python/`，说明在 `plugins/just-run/service/docs/clients/python-rust.md`。
- JR 源码：见 `plugins/service/docs/clients/python-rust.md`。

## 在 JR 项目中定位

需要从 JR 请求取得包路径时，在使用方的 `jr.yaml` 绑定本目录的清单。例如，使用方与源码目录 `client-python/` 同级：

```yaml
plugins:
  sdk: ../client-python/jr.yaml
```

在使用方目录运行 `global-jr run locate.yaml`，其中 `locate.yaml` 为：

```yaml
run:
  $sdk.locate: {}
```

结果中的 `directory` 指向包目录，`manifest` 指向 `pyproject.toml`，都是绝对路径。定位动作只返回路径。

## 独立交付

1. 在插件源码目录执行 `global-jr build`（需要 Bun），再执行 `global-jr publish`。
2. 交付整个 `feed/` 目录。使用方把 `sdk` 指向收到的 `feed/jr.yaml`。
3. 在使用方目录执行 `global-jr install --in .`，再运行上面的定位请求。
