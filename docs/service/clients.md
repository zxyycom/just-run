# 用 Python 或 Rust 调用 JR

从 JR 完整发行版取 [Python 包](../../clients/python/pyproject.toml)或 [Rust crate](../../clients/rust/Cargo.toml)，连接已运行的受信本机服务。两个客户端每次只提交一个动作，也能按原号互查结果。调用端无需 Node、JR 命令或项目清单。

客户端 `0.1.0` 使用 JR HTTP **协议 1**。带令牌时还要求匿名探活的 401 响应提供[实例身份头](#http-与-json-契约v1-单动作)；仅凭服务软件版本或协议号不能确认兼容。

下方的 `call` 和 `submit` 都是普通提交，只连接已有服务。要[先提交、稍后激活](../hosting/batches.md#待激活)或[补传附件](../hosting/files.md#传入文件与取件)，用 JR 命令。业务要留在本进程并共享额度时，另走[管理接口](#在调用进程内执行)。

## 准备连接

请部署方提供以下三项，放到调用进程的环境里：

- `JR_ADDRESS`：明确授权的 `127.0.0.1:端口`、`[::1]:端口` 或 `localhost:端口`（固定到 IPv4）。可带 `http://`，不用代理或重定向。这两个包只实现**直连回环**，不接受外部地址、路径、用户信息或查询串。
- `JR_INSTANCE`：部署方核实的 `health.instance`（本次进程身份），不是 `--instance` 使用的配置名 `default`。不要把未经核实的探活结果当作期望值。
- `JR_USER`：这个服务的普通用户令牌，由部署方安全注入；只传**变量名**给包。不要写入脚本、命令参数、版本库或日志。令牌限非空 ASCII 可见字符，不含空格。只给可信的地址使用；探测能识别误连，不是端口持有者的密码学证明。

**自行试跑**：两个示例都需要接收字符串、返回长度的 `count`。固定提交号只用于新测试服务；实际调用前[另选并保存提交号](#跨进程继续)。

1. 按[本机示例](../hosting/batches.md#本机示例)准备文件。在 `.local/service.yaml` 顶层增加 `auth: {tokenEnv: JR_USER, adminTokenEnv: JR_ADMIN}`，给服务进程注入两个不同的一次性值，再运行 `global-jr serve .local/service.yaml`。
2. 在同一目录的另一终端注入相同的 `JR_USER`，用 `global-jr service health --config .local/service.yaml --token-env JR_USER` 核对 `instance` 与启动回执一致、`admin: false`。按上述三项给调用端配置地址、进程身份和普通令牌。
3. 试完并核对原单后，管理员在服务工作目录执行 `global-jr service shutdown --config .local/service.yaml --token-env JR_ADMIN`。

若已有明确允许匿名直连的单机服务，两个示例的令牌参数都改传 `None`。客户端不会读取本机管理密钥。

## Python

将 `clients/python` 复制到空工作目录，保留路径。用 Python 3.11+ 创建虚拟环境（以下是 PowerShell）：

```powershell
python -m venv .venv
./.venv/Scripts/python -m pip install ./clients/python
```

构建依赖固定为 `setuptools==82.0.1`，运行时仅用标准库。离线时，在已备好该构建依赖的环境里先执行 `python -m pip wheel --no-index --no-build-isolation --no-deps -w wheels ./clients/python`，再用虚拟环境的 pip 执行 `install --no-index --find-links wheels jr-client`。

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

在另一个空工作目录中保留 `clients/rust`，用支持 2024 edition 的 Rust（已测 1.96）和 Cargo。在工作目录新建 `Cargo.toml`：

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

## 跨进程继续

首次提交前记录**地址、进程身份、提交号**，对应回执中的 `job.address`、`job.instance`、`job.id`。另一个进程使用同一地址和预期身份创建客户端，将示例中创建 `jr` 后的提交代码换成以下查询，保留 Rust 的 `Ok(())`：

| 已退出的提交方 | 接续方只查原号 | 核对结果 |
| --- | --- | --- |
| Python | Rust：`let r = jr.wait("python-quit", None)?;` | `r.status == jr_client::Status::Done` 且 `r.result == Some(json!(2))` |
| Rust | Python：`r = jr.wait("rust-quit")` | `r.status == Status.DONE and r.result == 2` |

服务重启会换进程身份。先让管理员核实[原状态与绑定](../hosting/recovery.md#保存和恢复)，再显式指定核准的新身份查询原号。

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
| `identity` / `version` / `protocol` | 服务或实例不匹配、协议号未支持、标记或回执结构损坏。停止并核实部署 |
| `not_found` / `conflict` | 当前实例没有记录 / 同号但内容或提交方式不同。核对原单与输入 |
| `transport` / `service` / `timeout` / `interrupted` | 连接中断、服务错误、超过预算、调用者停止等待 |
| `business` | `call` 遇到 `paused`、`failed`、`cancelled` 或 `unconfirmed`。看 Python 的 `error.status` 或 Rust 的 `Kind::Business(status)`，按[原单处置](../hosting/batches.md#根据回执继续)核实 |

## 在调用进程内执行

例如 Python 程序自己计算 `len("hello")`，但需要与托管作业共用 `cpu`。由受信的本机管理程序按[外部额度示例](../hosting/limits.md#在外部进程执行只申请共享额度)申请一份额度。上文的普通用户令牌没有管理权，两个作业客户端也不提供 `lease` 方法。

1. 按原 `owner`、`id` 查询额度，只有 `granted` 才开始。客户端的 `wait` 只查作业。
2. 在本地计算一次，核对结果为 `5`。服务只记录额度状态，重复查到 `granted` 不要求重算。
3. 即使业务失败，也要在实际占用结束后归还并核对 `released`。断线后查原实例上的原申请。

## HTTP 与 JSON 契约（v1 单动作）

1. 每次 PUT 或 GET 作业前，先匿名 `GET /health`。配置令牌时，只有收到 401、有效 JSON 错误和**唯一且与预期一致**的 `X-Just-Run-Instance` 响应头，才在**同一条直连 HTTP/1.1 连接**上带 `Authorization: Bearer <令牌>` 再次探活。实例不符报 `identity`，缺头或重复报 `protocol`；均不发令牌。旧服务若不返回此头，请升级服务。客户端不跟随跳转，不重连重发。
2. 探活成功为 200，例：`{"service":"just-run","version":1,"instance":"864f60a0-f860-486a-930b-5bb4c32741ca","admin":false}`。核对服务名、版本、期望实例和布尔权限标志后，才沿用该连接和身份请求作业。请求头 `X-Just-Run-Instance` 填预期实例号，服务在处理作业前核对，不符返回 412。
3. `PUT /jobs/{id}`，`Content-Type: application/json`，正文如 `{"run":{"$count":"hello"}}`。提交号为 1–128 个 ASCII 字母、数字、`_`、`-` 或非首位的点；不要用 `trigger-` 加 64 位小写十六进制数。两包都用普通提交。记录保留期间，普通提交按原号和原内容重放时返回原单（对象键顺序无关，数组顺序有关）；内容不同或原单用[待激活方式](../hosting/batches.md#待激活)提交时返回 409。查询用 `GET /jobs/{id}`，不带正文。
4. 正常响应为 200，最小示例：`{"id":"sample","status":"done","items":[{"id":"default","status":"done","result":5}]}`。必须是原号、单个 `default` 项、批与项同一已知状态；`done` 必须有 `result`。服务还可返回 `submissionId`，项可带 `error` 字符串、`action`、`version`、`progress` 和 `reasons` 等扩展。两包只交付 `job`、状态和完成结果；管理操作需要接管身份时，用 [JR 命令查原回执](../hosting/batches.md#根据回执继续)。
5. 错误为非成功状态码和 `{"error":"说明"}`。400/413/415 表示输入、大小或媒体类型错误，401/403 表示授权失败，404 表示查无记录，409 表示冲突，412 表示实例不符，5xx 表示服务错误。不要靠说明文字分类。

所有响应（含错误）必须含 `X-Just-Run: 1` 和 `Content-Type: application/json`（允许 charset）。正文按 `Content-Length` 读取，或使用无扩展、无尾字段的 `Transfer-Encoding: chunked`。每块数据后必须有 CRLF，最后以 `0\r\n\r\n` 结束；即使 JSON 已完整，分隔符错误或缺末尾空行也按协议错误处理。

仅发送 UTF-8 JSON，字符串键唯一，不带文件上传或连接配置；[引用与合并](../execution/requests.md#引用与合并)仍由服务解释。请求上限 1 MiB，两包接收最多 16 MiB 的未压缩响应。两个客户端都按完整 JSON 正文检查嵌套深度（根为 0，最多 100）。数字必须有限且绝对值不超过 `9007199254740991`，浮点按双精度处理；精确大整数或金额请与动作约定用字符串。

Rust 输入是 `&Value`。构造动态浮点值时先用 `jr_client::number(x)?`，直接把 NaN 或无穷交给 `json!` 会在调用前变成 null。启用同版 `serde_json` 的 `arbitrary_precision` 时，小数仍为 `Value::Number`，数值范围不变。

## 类型提示试验

以公开的 [Generate 输入描述](../../plugins/generate/input.schema.json)为例，只比较 `profile`、`model`、`prompt`、`duration`、`backend`，不连接生成服务。两份提示由[消费工作流](../../workflows/clients.ts)从同一描述生成并试用。

- Python 的 `TypedDict` 要求三个字符串，`NotRequired[int]` 表示可省略时长，`NotRequired[dict[str, Json]]` 可保存 `{"seed": null}`。直接用字典，运行期不强制类型。
- Rust 用三个 `String`、`Option<u64>` 和 `Option<Map<String, Value>>`。可选字段省略时需要显式跳过序列化；字典内的 `Value::Null` 与缺键不同。直接把普通可选字段映射成 `Option<T>` 会合并缺失和 null。

这五个字段手写只需一份短声明，生成减少重复录入，但仍须指定 JSON 映射与省略规则。正则、非空白、最小时长、授权及渠道参数限制仍由服务校验。试验不覆盖媒体联合类型，不在客户端引入通用生成器。
