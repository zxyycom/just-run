import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { object, type Json } from "@just-run/contracts";
import { maxDocumentBytes, parseJson, parseRequest } from "@just-run/dsl/document";
import type { Values } from "./contract.ts";
import { read, yamlFiles } from "./files.ts";

type SettingRequest = { file: string; provides: string[]; load: "first" | "each"; request: Values; field?: string };
export type RunSettingsRequest = (request: SettingRequest["request"], jrHome: string) => Promise<Json>;

export function requestReader() {
  const versions = new Map<string, { item: SettingRequest; values?: Values }>();
  return async (item: SettingRequest, produce: () => Promise<Values>) => {
    const { file, load, field } = item;
    // 同一设置文件中的各内联字段独立变化、独立复用。
    const key = field === undefined ? file : file + "\0" + field;
    if (load === "each") {
      versions.delete(key);
      return produce();
    }

    let version = versions.get(key);
    if (!version || !isDeepStrictEqual(item.provides, version.item.provides)
      || !isDeepStrictEqual(item.request, version.item.request)) {
      version = { item };
      versions.set(key, version);
    }
    if (version.values !== undefined) return version.values;
    // 同版本并发各自计算并返回，仅复用该版本最先成功的值。
    // 文件改写后，旧计算只能写入已脱离映射的旧版本。
    const values = await produce();
    version.values ??= values;
    return values;
  };
}

// 与实例名约束一致，文件 Schema 和预检共用这一条规则。实参和槽位留到实际取值。
const action = /^\$(?!ref$|merge$)[^\s$](?:[\s\S]*\S)?$/u;

function singleAction(value: Values) {
  const keys = Object.keys(value);
  return keys.length === 1 && action.test(keys[0]);
}

function checkEnvelope(request: Record<string, Json>) {
  for (const key of Object.keys(request)) {
    if (key !== "run" && key !== "defs") throw Error("顶层字段 " + key + " 不允许；只接受单个 run 和可选 defs");
  }
  if (request.defs !== undefined && !object(request.defs)) throw Error("/defs：需要对象");
  if (!object(request.run) || !singleAction(request.run)) {
    throw Error("/run：必须指定单个 $实例名，不能使用保留名 $ref 或 $merge");
  }
}

export function settingsRequests(run: RunSettingsRequest) {
  const load = requestReader();
  function source(item: SettingRequest) {
    const { file, provides, field } = item;
    return {
      file, provides, load: item.load,
      read(root: string, validate: (output: Values) => void) {
        return load(item, async () => {
          const result = await run(item.request, root);
          const output = field === undefined ? result : { [field]: result };
          const declared = new Set(provides);
          if (!object(output) || Object.keys(output).some(name => !declared.has(name))) {
            throw Error(file + "：请求结果必须是只含 provides 字段的对象");
          }
          validate(output);
          return output;
        });
      },
    };
  }
  return {
    schema: { type: "object", minProperties: 1, maxProperties: 1, propertyNames: { pattern: action.source } },
    decode(text: string) {
      // set 的字符串字段通常按原文保存；只把单动作 JSON 对象作为表达式写入。
      if (typeof text !== "string" || !text.trimStart().startsWith("{")) return;
      let value;
      try {
        value = parseJson(text);
      } catch {
        // 无效 JSON（包括重复键）不能再由宽松的普通值解析变成可调用对象。
        return text;
      }
      if (object(value) && singleAction(value)) return value;
    },
    inline(file: string, field: string, value: Values) {
      if (!singleAction(value)) return;
      return source({ file, field, provides: [field], load: "first", request: { run: value } });
    },
    files: (file: string) => readRequests(file).map(source),
  };
}

export function readRequests(file: string): SettingRequest[] {
  if (!isAbsolute(file) || !file.endsWith(".yaml")) throw Error(file + "：设置路径需要绝对 YAML 路径");
  const dir = file.slice(0, -".yaml".length) + ".jr";
  const owners = new Map<string, string>();
  return yamlFiles(dir).map(path => {
    const text = read(path, maxDocumentBytes);
    if (text === undefined) throw Error(path + "：请求文件已消失，请重试");
    try {
      const data = parseRequest(text, "yaml");
      if (!object(data)) throw Error("请求必须是对象");
      const { provides, load = "first", ...request } = data;
      if (!Array.isArray(provides) || !provides.length || !provides.every((name): name is string => typeof name === "string" && !!name && name.trim() === name)) {
        throw Error("provides 需要非空字段名数组");
      }
      if (load !== "first" && load !== "each") throw Error("load 只能是 first 或 each");
      for (const name of provides) {
        const prior = owners.get(name);
        if (prior) throw Error("provides 字段 " + name + " 与 " + prior + " 重复");
        owners.set(name, path);
      }
      checkEnvelope(request);
      return { file: path, provides, load, request };
    } catch (error) {
      throw Error(path + "：" + (error instanceof Error ? error.message : "请求无效"));
    }
  });
}
