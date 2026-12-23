import { fail, isInvalidResponse } from "./pipe.ts";

function isObject(value: unknown): value is Record<string, unknown> {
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

function text(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "string") fail();
  return value;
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

function metadata(input: unknown, mode: "slow" | "fast") {
  if (input == null) return null;
  const row = object(input);
  const network = text(row.network);
  const destinationIP = text(row.destinationIP);
  const process = text(row.process);
  const path = text(row.processPath);
  return {
    host: text(row.host), sniffHost: text(row.sniffHost), process,
    processPath: !process?.trim() && path && !path.includes("://") ? path.split(/[\\/]/).at(-1) : null,
    ...(mode === "slow" ? { network, destinationIP } : {}),
  };
}

function evidence(row: Record<string, unknown>, mode: "slow" | "fast") {
  return { rule: text(row.rule), rulePayload: text(row.rulePayload), metadata: metadata(row.metadata, mode) };
}

function flow(row: Record<string, unknown>) {
  const { chains, upload, download } = row;
  if (chains != null && !Array.isArray(chains)) fail();
  return {
    id: text(row.id), start: text(row.start), chains: chains?.map(name) ?? null,
    upload: upload == null ? null : nonNegativeInteger(upload),
    download: download == null ? null : nonNegativeInteger(download),
  };
}

function slowRow(value: unknown) {
  const row = object(value);
  return { ...evidence(row, "slow"), ...flow(row) };
}

// 无效流量行仍可能提供有效名称。保留行序，不替应用合并同 ID 或改写实走链。
function fastRow(value: unknown) {
  if (!isObject(value)) return null;
  let labels;
  try {
    labels = evidence(value, "fast");
    return { ...labels, ...flow(value) };
  } catch (error) {
    if (!isInvalidResponse(error)) throw error;
    if (!labels) return null;
    return { ...labels, id: null, start: null, chains: null, upload: null, download: null };
  }
}

export function connections(input: unknown) {
  const { connections, uploadTotal, downloadTotal } = object(input);
  if (connections !== null && !Array.isArray(connections)) fail();
  return {
    rows: (connections ?? []) as unknown[],
    uploadTotal: uploadTotal == null ? null : nonNegativeInteger(uploadTotal),
    downloadTotal: downloadTotal == null ? null : nonNegativeInteger(downloadTotal),
  };
}

export function slowFrame(input: unknown) {
  const { rows, ...totals } = connections(input);
  return { ...totals, connections: rows.map(slowRow) };
}

export function fastFrame(input: unknown) {
  const { rows, uploadTotal, downloadTotal } = connections(input);
  if (uploadTotal === null || downloadTotal === null) fail();
  return { uploadTotal, downloadTotal, connections: rows.map(fastRow) };
}

export function portNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) fail();
  return value;
}

export function configPort(input: unknown) {
  return portNumber(object(input)["mixed-port"]);
}
