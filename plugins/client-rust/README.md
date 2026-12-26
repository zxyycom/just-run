# JR Rust 客户端

使用支持 2024 edition 的 Rust 和 Cargo。在应用的 `Cargo.toml` 中添加指向本目录的路径依赖：

```toml
[dependencies]
jr-client = { path = "../client-rust" }
```

按实际位置调整 `path`，用 `use jr_client::Client;` 导入客户端。连接已运行的本机 JR 服务前，准备服务地址、实例身份和令牌：

- 完整 JR：包在 `clients/rust/`，说明在 `plugins/just-run/service/docs/clients/python-rust.md`。
- JR 源码：见 `plugins/service/docs/clients/python-rust.md`。

## 在 JR 项目中定位

需要从 JR 请求取得包路径时，在使用方的 `jr.yaml` 绑定本目录的清单。例如，使用方与源码目录 `client-rust/` 同级：

```yaml
plugins:
  sdk: ../client-rust/jr.yaml
```

在使用方目录运行 `global-jr run locate.yaml`，其中 `locate.yaml` 为：

```yaml
run:
  $sdk.locate: {}
```

结果中的 `directory` 指向包目录，`manifest` 指向 [Cargo.toml](Cargo.toml)，都是绝对路径。定位动作只返回路径。

## 独立交付

1. 在插件源码目录执行 `global-jr build`（需要 Bun），再执行 `global-jr publish`。
2. 交付整个 `feed/` 目录。使用方把 `sdk` 指向收到的 `feed/jr.yaml`。
3. 在使用方目录执行 `global-jr install --in .`，再运行上面的定位请求。
