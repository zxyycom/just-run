import { AsyncLocalStorage } from "node:async_hooks";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { object, type Json } from "../../src/model.ts";
import { expandRequest, maxDocumentBytes, parseRequest } from "../../src/request.ts";
import type { Values } from "./contract.ts";
import { read, yamlFiles } from "./files.ts";

export type SettingRequest = { file: string; provides: string[]; load: "first" | "each"; request: Record<string, Json> };

const chain = new AsyncLocalStorage<readonly string[]>();

export function requestReader() {
  const completed = new Map<string, { item: SettingRequest; values: Values }>();
  return async (item: SettingRequest, produce: () => Promise<Values>) => {
    const { file, load } = item;
    const prior = completed.get(file);
    if (load === "first" && prior && isDeepStrictEqual(item.provides, prior.item.provides)
      && isDeepStrictEqual(item.request, prior.item.request)) return prior.values;

    const parents = chain.getStore() ?? [];
    if (parents.includes(file)) throw Error(file + "：设置请求循环引用");
    if (prior) completed.delete(file);
    // 并发读取各自计算并返回，只有最先成功的普通值供后续读取复用。
    const values = await chain.run([...parents, file], produce);
    if (load === "first" && !completed.has(file)) completed.set(file, { item, values });
    return values;
  };
}

// 此阶段只检查声明与请求的外层，不加载绑定、不执行动作，也不解释业务输入。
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
      for (const key of Object.keys(request)) {
        if (key !== "run" && key !== "defs") throw Error("顶层字段 " + key + " 不允许；只接受单个 run 和可选 defs");
      }
      expandRequest(request, new Map(), { deferUnknown: true });
      return { file: path, provides, load, request };
    } catch (error) {
      throw Error(path + "：" + (error instanceof Error ? error.message : "请求无效"));
    }
  });
}
