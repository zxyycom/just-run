//! Just Run v1，单动作、显式回环地址，不启动服务或重试提交。
use std::env;
use std::fmt;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_core::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
pub use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Queued,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
    Unconfirmed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Input,
    Authorization,
    Identity,
    Version,
    Protocol,
    Transport,
    Timeout,
    Interrupted,
    NotFound,
    Conflict,
    Service,
    Business(Status),
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "JR {self:?}")
    }
}

impl std::error::Error for Kind {}

#[derive(Debug)]
pub struct Job {
    pub address: SocketAddr,
    pub instance: String,
    pub id: String,
}

#[derive(Debug)]
pub struct Error {
    pub kind: Kind,
    pub job: Job,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.kind.fmt(f)
    }
}

impl std::error::Error for Error {}

pub struct Receipt {
    pub job: Job,
    pub status: Status,
    pub task_id: Option<String>,
    pub execution_id: Option<String>,
    pub result: Option<Value>,
}

pub struct Client {
    address: SocketAddr,
    instance: String,
    token_env: Option<String>,
    timeout: Duration,
}

fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && !id.starts_with('.')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}

const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// 动态浮点值先走此入口，避免 json! 将 NaN 或无穷静默转成 null。
pub fn number(value: f64) -> Result<Value, Kind> {
    if value.abs() <= MAX_SAFE {
        Ok(value.into())
    } else {
        Err(Kind::Input)
    }
}

fn valid_value(v: &Value, depth: usize) -> bool {
    depth <= 100
        && match v {
            Value::Array(a) => a.iter().all(|v| valid_value(v, depth + 1)),
            Value::Object(o) => o.values().all(|v| valid_value(v, depth + 1)),
            Value::Number(n) => n.as_f64().is_some_and(|x| x.abs() <= MAX_SAFE),
            _ => true,
        }
}

fn body(id: &str, action: &str, input: &Value) -> Result<Vec<u8>, Kind> {
    if id.strip_prefix("trigger-").is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    }) || matches!(action, "" | "ref" | "merge")
        || action.trim() != action
        || action.starts_with('$')
        || !valid_value(input, 2)
    {
        return Err(Kind::Input);
    }
    let value = json!({"run": {(format!("${action}")): input}});
    let bytes = serde_json::to_vec(&value).map_err(|_| Kind::Input)?;
    if bytes.len() > 1024 * 1024 {
        return Err(Kind::Input);
    }
    Ok(bytes)
}

impl Client {
    pub fn new(
        address: &str,
        instance: &str,
        token_env: Option<&str>,
        timeout: Duration,
    ) -> Result<Self, Kind> {
        let address = address.strip_prefix("http://").unwrap_or(address);
        let address = address.strip_suffix('/').unwrap_or(address);
        let (host, port) = address.rsplit_once(':').ok_or(Kind::Input)?;
        let ip = match host {
            "localhost" | "127.0.0.1" => [127, 0, 0, 1].into(),
            "[::1]" => std::net::Ipv6Addr::LOCALHOST.into(),
            _ => return Err(Kind::Input),
        };
        if port.starts_with('0')
            || !port.bytes().all(|b| b.is_ascii_digit())
            || !valid_id(instance)
            || timeout.is_zero()
            || timeout > Duration::from_secs(86400)
            || token_env.is_some_and(|name| {
                name.is_empty()
                    || name.as_bytes()[0].is_ascii_digit()
                    || !name.bytes().all(|b| b == b'_' || b.is_ascii_alphanumeric())
            })
        {
            return Err(Kind::Input);
        }
        Ok(Self {
            address: SocketAddr::new(ip, port.parse().map_err(|_| Kind::Input)?),
            instance: instance.into(),
            token_env: token_env.map(str::to_owned),
            timeout,
        })
    }

    fn job(&self, id: &str) -> Job {
        Job {
            address: self.address,
            instance: self.instance.clone(),
            id: if valid_id(id) {
                id.into()
            } else {
                String::new()
            },
        }
    }

    pub fn submit(&self, id: &str, action: &str, input: &Value) -> Result<Receipt, Error> {
        self.run(id, Some((action, input)), false, None)
    }

    pub fn query(&self, id: &str) -> Result<Receipt, Error> {
        self.run(id, None, false, None)
    }

    pub fn wait(&self, id: &str, cancel: Option<&AtomicBool>) -> Result<Receipt, Error> {
        self.run(id, None, true, cancel)
    }

    pub fn call(&self, id: &str, action: &str, input: &Value) -> Result<Value, Error> {
        let receipt = self.run(id, Some((action, input)), true, None)?;
        receipt.result.ok_or(Error {
            kind: Kind::Business(receipt.status),
            job: receipt.job,
        })
    }

    fn run(
        &self,
        id: &str,
        submit: Option<(&str, &Value)>,
        wait: bool,
        cancel: Option<&AtomicBool>,
    ) -> Result<Receipt, Error> {
        let deadline = Instant::now() + self.timeout;
        let error = |kind| Error {
            kind,
            job: self.job(id),
        };
        if !valid_id(id) {
            return Err(error(Kind::Input));
        }
        let mut data = submit
            .map(|(action, input)| body(id, action, input))
            .transpose()
            .map_err(error)?;
        let mut identity = None;
        loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                return Err(error(Kind::Interrupted));
            }
            let receipt = self
                .exchange(id, deadline, data.as_deref(), submit.map(|s| s.0))
                .map_err(error)?;
            if identity.as_ref().is_some_and(|(task, execution)| {
                receipt.task_id.as_ref() != Some(task)
                    || receipt.execution_id.as_ref() != Some(execution)
            }) {
                return Err(error(Kind::Identity));
            }
            let left = remaining(deadline).map_err(error)?;
            if !wait || !matches!(receipt.status, Status::Queued | Status::Running) {
                return Ok(receipt);
            }
            identity = receipt.task_id.zip(receipt.execution_id);
            if data.take().is_none() {
                thread::sleep(left.min(Duration::from_millis(250)));
            }
        }
    }

    fn exchange(
        &self,
        id: &str,
        deadline: Instant,
        data: Option<&[u8]>,
        action: Option<&str>,
    ) -> Result<Receipt, Kind> {
        let token = self
            .token_env
            .as_ref()
            .map(|name| {
                env::var(name)
                    .ok()
                    .filter(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_graphic()))
                    .ok_or(Kind::Authorization)
            })
            .transpose()?;

        // 匿名探测、授权与作业请求锁在同一个套接字上；对端关闭时不重连或重发。
        let socket = TcpStream::connect_timeout(&self.address, remaining(deadline)?)?;
        let mut conn = BufReader::new(Connection { socket, deadline });
        let host = match self.address.port() {
            80 if self.address.is_ipv6() => "[::1]".into(),
            80 => "127.0.0.1".into(),
            _ => self.address.to_string(),
        };
        let mut request = |step| send(&mut conn, &host, &self.instance, token.as_deref(), step);
        if token.is_some() {
            request(Request::Probe)?;
        }
        let health = request(Request::Health)?;
        let version = health["version"].as_i64().ok_or(Kind::Protocol)?;
        if !health["admin"].is_boolean() || !health["instance"].is_string() {
            return Err(Kind::Protocol);
        }
        if health["service"] != "just-run" || health["instance"] != self.instance {
            return Err(Kind::Identity);
        }
        if version != 1 {
            return Err(Kind::Version);
        }
        let mut reply = request(Request::Job { id, data })?;
        let status = match reply["status"].as_str() {
            Some("queued") => Status::Queued,
            Some("running") => Status::Running,
            Some("paused") => Status::Paused,
            Some("done") => Status::Done,
            Some("failed") => Status::Failed,
            Some("cancelled") => Status::Cancelled,
            Some("unconfirmed") => Status::Unconfirmed,
            _ => return Err(Kind::Protocol),
        };
        let item = &reply["items"][0];
        if reply["id"] != id
            || reply["items"].as_array().is_none_or(|a| a.len() != 1)
            || item["id"] != "default"
            || item["status"] != reply["status"]
            || item.get("error").is_some_and(|e| !e.is_string())
            || (status == Status::Done && item.get("result").is_none())
        {
            return Err(Kind::Protocol);
        }
        if action
            .zip(item.get("action"))
            .is_some_and(|(expected, actual)| actual != expected)
        {
            return Err(Kind::Identity);
        }
        let (task_id, execution_id) = match (item.get("taskId"), item.get("executionId")) {
            (None, None) if health["executionControl"] != 1 => (None, None),
            (Some(Value::String(task)), Some(Value::String(execution)))
                if valid_id(task) && valid_id(execution) =>
            {
                (Some(task.clone()), Some(execution.clone()))
            }
            _ => return Err(Kind::Protocol),
        };
        let result = (status == Status::Done).then(|| reply["items"][0]["result"].take());
        Ok(Receipt {
            job: self.job(id),
            status,
            task_id,
            execution_id,
            result,
        })
    }
}

fn remaining(deadline: Instant) -> Result<Duration, Kind> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or(Kind::Timeout)
}

impl From<io::Error> for Kind {
    fn from(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => Self::Timeout,
            io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidData => Self::Protocol,
            _ => Self::Transport,
        }
    }
}

struct Connection {
    socket: TcpStream,
    deadline: Instant,
}

impl Read for Connection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let left = remaining(self.deadline).map_err(|_| io::ErrorKind::TimedOut)?;
        self.socket.set_read_timeout(Some(left))?;
        self.socket.read(buf)
    }
}

// 首行前断连是传输失败，响应已经开始后缺行是协议错误。
fn line(conn: &mut BufReader<Connection>, eof: Kind) -> Result<String, Kind> {
    let mut line = String::new();
    conn.take(8192).read_line(&mut line)?;
    if line.is_empty() {
        return Err(eof);
    }
    if !line.ends_with("\r\n") {
        return Err(Kind::Protocol);
    }
    line.truncate(line.len() - 2);
    Ok(line)
}

enum Request<'a> {
    Probe,
    Health,
    Job { id: &'a str, data: Option<&'a [u8]> },
}

fn send(
    conn: &mut BufReader<Connection>,
    host: &str,
    instance: &str,
    token: Option<&str>,
    step: Request<'_>,
) -> Result<Value, Kind> {
    let probe = matches!(step, Request::Probe);
    let (mut request, body) = match step {
        Request::Probe | Request::Health => {
            (format!("GET /health HTTP/1.1\r\nHost: {host}\r\n"), None)
        }
        Request::Job { id, data } => {
            let method = if data.is_some() { "PUT" } else { "GET" };
            (
                format!(
                    "{method} /jobs/{id} HTTP/1.1\r\nHost: {host}\r\nX-Just-Run-Instance: {instance}\r\n"
                ),
                data,
            )
        }
    };
    if let Some(token) = token.filter(|_| !probe) {
        request += &format!("Authorization: Bearer {token}\r\n");
    }
    if let Some(data) = body {
        request += &format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            data.len()
        );
    }
    request += "\r\n";
    let stream = conn.get_mut();
    for mut data in [request.as_bytes(), body.unwrap_or_default()] {
        while !data.is_empty() {
            stream
                .socket
                .set_write_timeout(Some(remaining(stream.deadline)?))?;
            let sent = stream.socket.write(data)?;
            if sent == 0 {
                return Err(Kind::Transport);
            }
            data = &data[sent..];
        }
    }

    let status = line(conn, Kind::Transport)?;
    let mut parts = status.split(' ');
    if parts.next() != Some("HTTP/1.1") {
        return Err(Kind::Protocol);
    }
    let code: u16 = parts
        .next()
        .filter(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_digit()))
        .ok_or(Kind::Protocol)?
        .parse()
        .map_err(|_| Kind::Protocol)?;
    let mut headers = std::collections::HashMap::new();
    loop {
        let h = line(conn, Kind::Protocol)?;
        if h.is_empty() {
            break;
        }
        let (k, v) = h.split_once(':').ok_or(Kind::Protocol)?;
        // 不能把冒号前带空白的实例头当作另一个无关字段，绕过探测时的唯一性检查。
        if headers.len() >= 64
            || k.is_empty()
            || !k
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
            || headers
                .insert(
                    k.to_ascii_lowercase(),
                    v.trim_matches([' ', '\t']).to_owned(),
                )
                .is_some()
        {
            return Err(Kind::Protocol);
        }
    }
    let header = |key: &str| headers.get(key).map(String::as_str);
    if header("x-just-run") != Some("1")
        || !header("content-type").is_some_and(|s| {
            s.split(';')
                .next()
                .unwrap()
                .trim()
                .eq_ignore_ascii_case("application/json")
        })
        || header("content-encoding").is_some()
    {
        return Err(Kind::Protocol);
    }
    match header("x-just-run-instance") {
        None if probe && code == 401 => return Err(Kind::Protocol),
        Some(actual) if actual != instance => return Err(Kind::Identity),
        _ => {}
    }
    const MAX: usize = 16 * 1024 * 1024;
    let mut bytes = Vec::new();
    match (header("content-length"), header("transfer-encoding")) {
        (Some(len), None) if len.bytes().all(|b| b.is_ascii_digit()) => {
            let size = len
                .parse::<usize>()
                .ok()
                .filter(|n| *n <= MAX)
                .ok_or(Kind::Protocol)?;
            bytes.resize(size, 0);
            conn.read_exact(&mut bytes)?;
        }
        (None, Some(encoding)) if encoding.eq_ignore_ascii_case("chunked") => loop {
            let hex = line(conn, Kind::Protocol)?;
            if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(Kind::Protocol);
            }
            let size = usize::from_str_radix(&hex, 16).map_err(|_| Kind::Protocol)?;
            if size > MAX - bytes.len() {
                return Err(Kind::Protocol);
            }
            let start = bytes.len();
            bytes.resize(start + size, 0);
            conn.read_exact(&mut bytes[start..])?;
            let mut separator = [0; 2];
            conn.read_exact(&mut separator)?;
            if separator != *b"\r\n" {
                return Err(Kind::Protocol);
            }
            if size == 0 {
                break;
            }
        },
        _ => return Err(Kind::Protocol),
    }
    // Value 会覆盖重复键；先单独查重。合并 arbitrary_precision 后小数也会走
    // visit_map，实际值必须交由 serde_json 自己解码。
    serde_json::from_slice::<UniqueKeys>(&bytes).map_err(|_| Kind::Protocol)?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| Kind::Protocol)?;
    if !value.is_object() || !valid_value(&value, 0) {
        return Err(Kind::Protocol);
    }
    match code {
        200 if probe => return Err(Kind::Authorization),
        200 => {}
        _ if !value["error"].is_string() => return Err(Kind::Protocol),
        401 if probe => {}
        400 | 413 | 415 => return Err(Kind::Input),
        401 | 403 => return Err(Kind::Authorization),
        404 => return Err(Kind::NotFound),
        409 => return Err(Kind::Conflict),
        412 => return Err(Kind::Identity),
        500..=599 => return Err(Kind::Service),
        _ => return Err(Kind::Protocol),
    }
    if !matches!(step, Request::Job { .. })
        && header("connection")
            .is_some_and(|v| v.split(',').any(|s| s.trim().eq_ignore_ascii_case("close")))
    {
        return Err(Kind::Transport);
    }
    Ok(value)
}

struct UniqueKeys;

impl<'de> Deserialize<'de> for UniqueKeys {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(Self)
    }
}

impl<'de> Visitor<'de> for UniqueKeys {
    type Value = Self;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("JSON with unique keys")
    }

    fn visit_unit<E>(self) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self, A::Error> {
        while seq.next_element::<Self>()?.is_some() {}
        Ok(self)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self, A::Error> {
        let mut keys = std::collections::HashSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if !keys.insert(key) {
                return Err(de::Error::custom("duplicate key"));
            }
            map.next_value::<Self>()?;
        }
        Ok(self)
    }
}
