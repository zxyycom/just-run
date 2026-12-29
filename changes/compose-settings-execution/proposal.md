# Proposal

让动作按需读取设置时，能选用所在环境提供的执行能力。

## Why

完整发行件中，只要引入 Settings 默认入口，就可能同时带入 Local 加载器。改用裸包能通过部分接入检查，取值却仍可能在另一套额度和绑定下执行。

## Outcome

插件作者可以保留内联取值、文件请求和授权回调，单独选择执行端。宿主能约束实际调用，独立 Node 用户仍可直接使用默认入口。

## Scope

### Intended Change

按真实依赖拆分 System One 离线检查。分离 Settings 的请求解析和默认执行装配，以 Magpie 网关查询验证本地及托管调用。
Object Store 的独立验收由 `isolate-object-store-check` 承接。

### Resulting Impacts

同步包导出、使用说明与契约测试，验证普通 Node 包和完整发行件。保留已有配置语法、授权和静态检查；按实际需要选择已有组合或最小接入点。

## Success Criteria

- System One 检查可从完整发行件独立接入，发送、刷新和命令用法保持可用。
- 同版 Settings 脱离 Local 实现仍能按需处理受信请求和回调，缺执行端时只在需要它时失败。独立 Node 默认入口继续解析全局动作。
- 用 Magpie 比较静态值与取值动作。托管时只执行明确绑定的目标，原单不随换版切换，取消和额度由宿主管理。核实能力缺失及兼容边界。

## Affected Owners

[Settings](../../plugins/settings/README.md)、[System One](../../plugins/extensions/system-one/README.md)、[Magpie](../../plugins/extensions/magpie/README.md)、[调用环境](../../docs/composition/invocation.md)与[服务接入](../../plugins/service/docs/operations/attachments.md)。
