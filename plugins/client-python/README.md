# JR Python 客户端

本目录是独立的原生包和 JR 插件。复制本目录供 pip 安装使用；调用客户端不需要 Node 或 JR。在 JR 源码或完整发行版中，连接准备和调用示例见 `docs/service/clients.md`。

## 在 JR 项目中定位

在使用方 `jr.yaml` 中绑定本插件（下例为源码同级目录；完整发行版使用 `clients/python/jr.yaml`，路径按实际位置调整）：

```yaml
plugins:
  sdk: ../client-python/jr.yaml
```

在使用方目录运行 `global-jr run locate.yaml`，其中 `locate.yaml` 为：

```yaml
run:
  $sdk.locate: {}
```

动作返回包的绝对路径 `directory` 和清单绝对路径 `manifest`，不安装包或连接服务。选择语言时绑定对应插件，而非传入语言参数。

## 独立交付

在本目录执行 `global-jr build`（需要 Bun）和 `global-jr publish`，交付生成的整个 `feed/`。使用方将绑定改为发行清单路径，在使用方目录执行 `global-jr install --project .`，再运行上述请求。原生包交付资源在 `jr.yaml` 中逐项声明。
