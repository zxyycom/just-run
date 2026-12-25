# JR 服务客户端

**只用 Python 或 Rust**：复制本目录下的 `python/` 或 `rust/`，保留包内布局。将前者交给 pip，或将后者作为 Cargo 的路径依赖。调用客户端不需要 Node、JR 命令或 `jr.yaml`。

连接准备、调用示例和 HTTP 契约见完整 JR 发行版的 `docs/service/clients.md`。

## 在 JR 项目中定位语言包

假设使用方目录下有完整的 `clients/`。在使用方的 `jr.yaml` 中绑定插件：

```yaml
plugins:
  sdk: ./clients/jr.yaml
```

将以下请求保存为使用方目录下的 `locate.yaml`，在该目录运行 `global-jr run locate.yaml`：

```yaml
run:
  $sdk.locate: {language: python}
```

`language` 只接受 `python` 和 `rust`。动作只定位文件，不安装语言包或连接服务。结果包含两个绝对路径：

- `directory`：可交给 pip 或 Cargo 的包目录。
- `manifest`：Python 的 `pyproject.toml` 或 Rust 的 `Cargo.toml`。

## 单独发布插件

1. 在客户端源码目录依次执行 `global-jr build`（需要 Bun）和 `global-jr publish`，交付生成的整个 `feed/`。
2. 使用方将上例的绑定改为发行清单的相对路径（如 `../feed/jr.yaml`），在使用方目录执行 `global-jr install --project .`，再运行同一请求。

语言包文件由本项目 `jr.yaml` 的 `resources` 逐项声明。新增运行或构建所需文件时同步更新清单，避免交付测试、缓存和构建产物。
