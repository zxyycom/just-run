import { win32 } from "node:path";
import { fail, isInvalidResponse } from "./pipe.ts";

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown) {
  if (!isObject(value)) fail();
  return value;
}

function name(value: unknown) {
  if (typeof value !== "string" || !value.length || value.length > 1024) fail();
  return value;
}

function isText(value: unknown): value is string | null | undefined {
  return value == null || typeof value === "string";
}

function text(value: unknown) {
  if (!isText(value)) fail();
  return value ?? null;
}

function nonNegativeInteger(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail();
  return value;
}

export function delay(value: unknown) {
  const ms = nonNegativeInteger(object(value).delay);
  if (ms > 65535) fail();
  return ms;
}

function proxy(value: unknown) {
  const row = object(value);
  const { all, alive, history } = row;
  if (all != null && (!Array.isArray(all) || !all.every(item => typeof item === "string"))) fail();
  if (alive != null && typeof alive !== "boolean") fail();
  if (history != null && !Array.isArray(history)) fail();
  let last: number | undefined;
  for (const sample of history ?? []) last = delay(sample);
  const provider = row["provider-name"];
  if (provider !== undefined && typeof provider !== "string") fail();
  // 保留组标记和最后一条记录，避免把整张成员表和历史带给调用方。
  return {
    name: name(row.name), type: name(row.type), "provider-name": provider,
    all: all == null ? null : [] as string[], now: text(row.now), alive: alive ?? null,
    history: last === undefined ? [] : [{ delay: last }],
  };
}

function provider(value: unknown) {
  const { name: label, vehicleType, proxies } = object(value);
  if (vehicleType !== "HTTP" && vehicleType !== "File" && vehicleType !== "Inline" && vehicleType !== "Compatible") fail();
  if (!Array.isArray(proxies)) fail();
  return { name: name(label), vehicleType, proxies: proxies.map(proxy) };
}

function dictionary<T>(input: unknown, project: (value: unknown) => T) {
  const output: Record<string, T> = Object.create(null);
  for (const [key, value] of Object.entries(object(input))) output[name(key)] = project(value);
  return output;
}

export function providers(input: unknown) {
  return { providers: dictionary(object(input).providers, provider) };
}

export function proxies(input: unknown) {
  return { proxies: dictionary(object(input).proxies, proxy) };
}

type Fields = Record<string, unknown>;
export type Projection<T> = (metadata: Fields | null, flowValid: boolean) => T;

function network(row: Fields) {
  return { network: text(row.network), destinationIP: text(row.destinationIP) };
}

// 只接收单个名称或路径。先排除另起的路径、选项等参数迹象，不拆命令行。
function unsafeName(value: string) {
  if (/[\x00-\x1f"<>|?*]/.test(value)) return true;
  const raw = value.trim();
  // 两侧有空格的连字符可属于名称；空白后另起的 ./、../ 也可能指向参数文件。
  return /\s(?:-\S|\.{0,2}[\\/])/.test(raw) || /\.(?:exe|com|cmd|bat)\s|\.exe\//i.test(raw);
}

function otherFieldsValid(row: Fields | null, flowValid: boolean) {
  return flowValid && isText(row?.network) && isText(row?.destinationIP);
}

function fallbackNames(row: Fields, flowValid: boolean) {
  const { process, processPath: path } = row;
  if (!isText(process) || !isText(path)) {
    // 旧快帧无法标注其他异常。原本因类型错误丢弃的行，只在其余字段正常时恢复合格的另一侧。
    if (!otherFieldsValid(row, flowValid)) fail();
    return { process: processName(process, "process").name, processPath: processName(path, "processPath").name };
  }
  return {
    process: process && (/[\\/:]/.test(process) || unsafeName(process)) ? null : process ?? null,
    processPath: !process?.trim() && path && !path.includes("://") && !unsafeName(path) ? path.split(/[\\/]/).at(-1) : null,
  };
}

// 旧调用方依赖精确字段和相对路径回退，不把回退值当成第二份依据。
export function fallbackProjection(mode: "slow" | "fast") {
  return (row: Fields | null, flowValid: boolean) => ({
    metadata: row && {
      host: text(row.host), sniffHost: text(row.sniffHost), ...fallbackNames(row, flowValid),
      ...(mode === "slow" ? network(row) : {}),
    },
  });
}

function absoluteFilename(path: string) {
  const drive = /^[a-z]:[\\/](?![\\/])/i.test(path);
  const unc = /^\\\\[^\\/.][^\\/]*[\\/][^\\/]+[\\/]/.test(path);
  if (!drive && !unc && !/^\/(?!\/)/.test(path)) return null;
  if (path.includes(":", drive ? 2 : 0) || /[\\/]$/.test(path)) return null;
  return win32.basename(path);
}

// 让 observe.d.mts 内联结构，避免制品使用方沿类型引用加载 frames.ts 源码。
type NameEvidence = { state: "present"; name: string } | { state: "missing" | "invalid"; name: null };

function processName(value: unknown, source: "process" | "processPath"): NameEvidence {
  if (value == null) return { state: "missing", name: null };
  if (typeof value !== "string") return { state: "invalid", name: null };
  const raw = value.trim();
  if (!raw || /^unknown$/i.test(raw)) return { state: "missing", name: null };
  if (unsafeName(value)) return { state: "invalid", name: null };
  const file = source === "process" ? raw : absoluteFilename(raw);
  if (!file || /[\\/:]|\.$/.test(file) || (/\s/.test(file) && !/\.exe$/i.test(file))) {
    return { state: "invalid", name: null };
  }
  if (/^unknown$/i.test(file)) return { state: "missing", name: null };
  return { state: "present", name: file };
}

function processMetadata(row: Fields) {
  return {
    host: text(row.host), sniffHost: text(row.sniffHost),
    fromProcess: processName(row.process, "process"),
    fromPath: processName(row.processPath, "processPath"),
  };
}

export function fastEvidence(row: Fields | null, flowValid: boolean) {
  // 不传地址，但裁剪前要区分可缺的字段和类型错误。
  return {
    metadata: row && processMetadata(row),
    otherFieldsValid: otherFieldsValid(row, flowValid),
  };
}

export function slowEvidence(row: Fields | null) {
  return { metadata: row && { ...processMetadata(row), ...network(row) }, otherFieldsValid: true };
}

function evidence<T>(row: Fields, project: Projection<T>, flowValid: boolean) {
  return {
    rule: text(row.rule), rulePayload: text(row.rulePayload),
    ...project(row.metadata == null ? null : object(row.metadata), flowValid),
  };
}

function flow(row: Fields) {
  const { chains, upload, download } = row;
  if (chains != null && !Array.isArray(chains)) fail();
  return {
    id: text(row.id), start: text(row.start), chains: chains?.map(name) ?? null,
    upload: upload == null ? null : nonNegativeInteger(upload),
    download: download == null ? null : nonNegativeInteger(download),
  };
}

// 无效流量行仍可能提供有效名称。保留行序，不替应用合并同 ID 或改写实走链。
function fastRow<T>(value: unknown, project: Projection<T>) {
  if (!isObject(value)) return null;
  let fields;
  try {
    fields = flow(value);
  } catch (error) {
    if (!isInvalidResponse(error)) throw error;
  }
  try {
    const labels = evidence(value, project, fields !== undefined);
    return { ...labels, ...(fields ?? { id: null, start: null, chains: null, upload: null, download: null }) };
  } catch (error) {
    if (!isInvalidResponse(error)) throw error;
    return null;
  }
}

export function connectionEnvelope(input: unknown) {
  const { connections, uploadTotal, downloadTotal } = object(input);
  if (connections !== null && !Array.isArray(connections)) fail();
  const rows: unknown[] = connections ?? [];
  return {
    rows,
    uploadTotal: uploadTotal == null ? null : nonNegativeInteger(uploadTotal),
    downloadTotal: downloadTotal == null ? null : nonNegativeInteger(downloadTotal),
  };
}

export function slowFrame<T>(input: unknown, project: Projection<T>) {
  const { rows, ...totals } = connectionEnvelope(input);
  const connections = rows.map(value => {
    const row = object(value);
    return { ...evidence(row, project, true), ...flow(row) };
  });
  return { ...totals, connections };
}

export function fastFrame<T>(input: unknown, project: Projection<T>) {
  const { rows, uploadTotal, downloadTotal } = connectionEnvelope(input);
  if (uploadTotal === null || downloadTotal === null) fail();
  return { uploadTotal, downloadTotal, connections: rows.map(value => fastRow(value, project)) };
}

export function portNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) fail();
  return value;
}

export function configPort(input: unknown) {
  return portNumber(object(input)["mixed-port"]);
}
