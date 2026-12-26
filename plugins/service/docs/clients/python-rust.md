# 用 Python 或 Rust 调用 JR

向已运行的受信本机服务提交单个动作，调用端无需安装 Node 或 JR。先[核对连接](#准备连接)，再选 [Python](#python) 或 [Rust](#rust) 试跑。两种客户端可以[按原提交号互查结果](#跨进程继续)。

复制整个包目录，按右列放置。需要在 JR 项目中定位包时，见各包说明。

| 语言 | 仓库源码 | 完整发行版与示例位置 |
| --- | --- | --- |
| [Python 包](../../../client-python/README.md) | `plugins/client-python` | `clients/python` |
| [Rust 包](../../../client-rust/README.md) | `plugins/client-rust` | `clients/rust` |

[`call` 和 `submit`](#选择方法与处理错误) 都是普通提交。要[稍后激活](../requests/batches.md#待激活)、[补传附件](../requests/files.md#授权本机附件)或[按执行控制和重跑](../requests/executions.md)，用 JR 命令。
业务留在调用进程、只向服务申请共享额度时，改用[管理接口](../operations/limits.md#在外部进程执行只申请共享额度)。

## 准备连接

带令牌连接时，先确认服务支持[匿名探活时返回实例身份头](protocol.md#建立连接)。请部署方提供以下三项，放到调用进程的环境里：

- `JR_ADDRESS`：明确授权的 `127.0.0.1:端口`、`[::1]:端口` 或 `localhost:端口`（固定到 IPv4）。可带 `http://`，不用代理或重定向。这两个包只实现**直连回环**，不接受外部地址、路径、用户信息或查询串。
- `JR_INSTANCE`：部署方核实的 `health.instance`（本次进程身份），不是 `--instance` 使用的配置名 `default`。不要把未经核实的探活结果当作期望值。
- `JR_USER`：这个服务的普通用户令牌，由部署方安全注入；只传**变量名**给包。不要写入脚本、命令参数、版本库或日志。令牌限非空 ASCII 可见字符，不含空格。只给可信的地址使用；探测能识别误连，不是端口持有者的密码学证明。

若已有明确允许匿名直连的单机服务，两个示例的令牌参数都改传 `None`。客户端不会读取本机管理密钥。

### 自行试跑

两个示例都需要接收字符串、返回长度的 `count`。固定提交号只用于新测试服务；实际调用前[另选并保存提交号](#跨进程继续)。

1. 按[本机示例](../requests/batches.md#本机示例)准备文件，先不启动。在 `.local/service.yaml` 顶层增加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`。
2. 给服务进程注入两个不同的一次性值，再运行 `global-jr serve .local/service.yaml`。仅在 `started: true` 时继续。
3. 在同一目录的另一终端注入相同的 `JR_USER`，执行 `global-jr service health --config .local/service.yaml --token-env JR_USER`。
   核对 `instance` 与启动回执一致、`admin: false`，再配置调用进程的三个环境变量。
4. 试完并核对原单后，管理员在服务工作目录用已注入 `JR_ADMIN` 的终端执行 `global-jr service shutdown --config .local/service.yaml --token-env JR_ADMIN`。

## Python

将 `clients/python` 复制到空工作目录，保留路径。用 Python 3.11+ 创建虚拟环境（以下是 PowerShell）：

```powershell
python -m venv .venv
./.venv/Scripts/python -m pip install ./clients/python
```

构建依赖由 [pyproject.toml](../../../client-python/pyproject.toml) 固定，运行时仅用标准库。

离线安装分两步：

1. 在备好构建依赖的环境中执行 `python -m pip wheel --no-index --no-build-isolation --no-deps -w wheels ./clients/python`。
2. 用虚拟环境的 pip 执行 `install --no-index --find-links wheels jr-client`。

保存为 `demo.py`，运行 `./.venv/Scripts/python demo.py`。先核对计数为 `5`，再提交第二项，输出 `python-quit`。

```python
import os
from jr_client import Client, Status

jr = Client(os.environ["JR_ADDRESS"], os.environ["JR_INSTANCE"], "JR_USER", timeout=15)
if jr.call("python-demo", "count", "hello") != 5:
    raise RuntimeError("count 应返回 5")
receipt = jr.submit("python-quit", "count", "中文")
print(receipt.job.id)
```

## Rust

在另一个空工作目录中保留 `clients/rust`，用支持 2024 edition 的 Rust 和 Cargo。在工作目录新建 `Cargo.toml`：

```toml
[package]
name = "consumer"
version = "0.1.0"
edition = "2024"

[dependencies]
jr-client = { path = "clients/rust" }
```

新建 `src/main.rs`，运行 `cargo run`（已有依赖缓存可用 `cargo run --offline`）。计数为 `5` 后再提交第二项，输出 `rust-quit`。包内 `Cargo.lock` 供单独检查客户端用，应用应保留自己的锁。

```rust
use jr_client::{Client, json};
use std::{env, time::Duration};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let jr = Client::new(&env::var("JR_ADDRESS")?, &env::var("JR_INSTANCE")?,
                         Some("JR_USER"), Duration::from_secs(15))?;
    assert_eq!(jr.call("rust-demo", "count", &json!("hello"))?, 5);
    let receipt = jr.submit("rust-quit", "count", &json!("中文"))?;
    println!("{}", receipt.job.id);
    Ok(())
}
```

Rust 输入是 `&Value`。构造动态浮点值时先用 `jr_client::number(x)?`，直接把 NaN 或无穷交给 `json!` 会在调用前变成 null。
启用同版 `serde_json` 的 `arbitrary_precision` 时，小数仍为 `Value::Number`，[数值范围](protocol.md#传输和数值边界)不变。

## 跨进程继续

首次提交前记录**地址、进程身份、提交号**，对应回执中的 `job.address`、`job.instance`、`job.id`。另一个进程使用同一地址和预期身份创建客户端，将示例中创建 `jr` 后的提交代码换成以下查询，保留 Rust 的 `Ok(())`：

| 已退出的提交方 | 接续方只查原号 | 核对结果 |
| --- | --- | --- |
| Python | Rust：`let r = jr.wait("python-quit", None)?;` | `r.status == jr_client::Status::Done` 且 `r.result == Some(json!(2))` |
| Rust | Python：`r = jr.wait("rust-quit")` | `r.status == Status.DONE and r.result == 2` |

服务重启会换进程身份。先让管理员核实[原状态与绑定](../operations/recovery.md#保存和恢复)，再显式指定核准的新身份查询原号。

**确认是同一次执行**：提交号清理后可复用。跨进程或分次查询时，交接并比对回执的 `task_id`（任务）和 `execution_id`（这次执行）。未声明执行控制能力的服务可省略这对字段，此时两者均为 `None`。

## 选择方法与处理错误

| 方法 | 承诺 |
| --- | --- |
| `submit(id, action, value)` | 按服务端动作名（不带 `$`）提交一个动作。只返回本次回执，接管不等于完成 |
| `query(id)` | 只查一次，不提交。查到业务失败也是一次成功查询 |
| Python `wait(id, cancel=event)` / Rust `wait(id, Some(&flag))` | 只查原号，`queued` 或 `running` 时隔 250 ms 再查，其余状态返回回执。可省略 Python 的 `threading.Event` 或在 Rust 传 `None`。设置事件或 `AtomicBool` 在下次查询前停止等待，不会取消服务工作 |
| `call(id, action, value)` | 提交一次，必要时查原号，只有 `done` 返回业务值。已完成的 JSON null 对应 Python `None` / Rust `Value::Null` |

超时是**一次方法调用**的总预算（正数，最多一天），包括探测、读写和轮询。停止等待、超时、断线、坏回执或 404 都不能证明上游没执行；查原单，不要换号重发。

Python 捕获 `jr_client.Error` 查看 `kind`，Rust 构造错误为 `Kind`，作业错误为 `Error`，查看 `kind`（同名驼峰枚举，如 `Kind::NotFound`）。客户端不把响应错误原文、输入或令牌拼入诊断。

| 类别 | 处理 |
| --- | --- |
| `input` / `authorization` | 核对本地值、动作输入或服务权限，不自动换身份 |
| `identity` | 服务、实例或动作不符；或在同一次 `wait` / `call` 中，格式有效的回执与已知任务号或执行号不符。停止并核实原服务和原单 |
| `version` / `protocol` | 版本不受支持，或标记与回执格式错误。对照 [HTTP 与 JSON 契约](protocol.md)核对响应和必需的身份字段 |
| `not_found` / `conflict` | 当前实例没有记录 / 同号但内容或提交方式不同。核对原单与输入 |
| `transport` / `service` / `timeout` / `interrupted` | 连接中断、服务错误、超过预算、调用者停止等待 |
| `business` | `call` 遇到 `paused`、`failed`、`cancelled` 或 `unconfirmed`。看 Python 的 `error.status` 或 Rust 的 `Kind::Business(status)`，按[原单处置](../requests/batches.md#根据回执继续)核实 |
