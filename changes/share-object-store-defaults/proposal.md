# Proposal

让 OSS 在不同项目、CLI 与 Node 之间共享同一份用户设置和取钥方式。

## Why

命令已经能选存储配置，但换配置不会同步切换凭据来源。Node 调用方还要自己把环境字段转换成客户端参数。让每个业务项目复制一遍这套逻辑，会让默认选择、权限和错误处理各不相同。

## Outcome

用户只配置一次受信目标和凭据来源，项目 A 的上传命令、项目 B 不带 CLI 的 Node 客户端都能使用。显式传参仍可独立工作，服务端权限不随个人设置改变。

## Scope

### Intended Change

保留全参数客户端、新增默认客户端并让 CLI 复用设置选择和惰性取值。

### Resulting Impacts

默认配置只使用 JR Settings。移除原 JSON 配置读取和切换标记，保留显式环境路径和执行端动作。更新插件包、独立制品与离线示例。

## Success Criteria

- 同一文件经全参数 Node、默认 Node、默认 CLI 和改挂命令得到同一授权域内的对象引用。换默认配置后，新调用切换，显式选用不改默认值。
- 用户替换取钥绑定后两个默认入口都采用新来源。帮助、离线检查和全部命中本地确认的准备与复查不取钥；同批并发准备多件需要联网时只取钥一次，出链即使命中确认也须签名。
- 默认与命名配置不受原 JSON 或标记影响；目标或凭据无效不借用其他身份。显式 `--env`、执行端动作和独立全参数 Node 入口仍能独立工作。

## Affected Owners

[对象存储](../../plugins/object-store/README.md)、[接入约定](../../plugins/object-store/integration.md)及[集成验证](../../docs/testing/integrations.md)。
