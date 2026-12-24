# Proposal

本草案按 [Issue #11](https://github.com/zxyycom/just-run/issues/11) 让同一棵命令树在没有刷新插件时仍能查询本地目录。

## Why

固定 YAML 把刷新回调传给目录动作。普通查询根本不会调用它，但今天会先因缺包失败。要求每个使用方重写命令树，或者取消所有绑定的预检，都会影响与刷新无关的工作。

## Outcome

当提供方标为可选的直接依赖确实未安装时，本地和挂载后的普通入口仍可发现、预览和使用。直接请求缺失动作或在分支中实际调用它时，报出具体别名与包名。必需依赖缺失或已装依赖损坏仍然报错。

## Success Criteria

- 按原 Issue 构造 `provider/tool` 和 `consumer/judge`。未装可选包时，两边的 `plugin list --project .` 都能列出可用入口，`check` 可预览且执行返回 `pong`，`models` 可预览且执行返回 `local`。
- 两边的 `models --refresh` 都报缺少 `extra` 和 `@fixture/extra`。只在使用方或全局环境提供同名实现仍失败，不误报刷新成功。
- 提供方安装正确依赖后，普通查询调用刷新零次，每次显式刷新恰好一次。去掉可选标记、断开链接、写坏清单或删去已安装包的目标动作时保留严格错误。
