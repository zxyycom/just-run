import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve as absolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isNode, isScalar, parseDocument } from "yaml";
import { object, type Json } from "@just-run/contracts/values";
import { isDeviceName } from "@just-run/paths";
import parseYaml from "@just-run/dsl/yaml";
import { compileSettings, layerSource, sharedDeclaration, scopes, type Layer, type Scope, type Values } from "./contract.ts";
import { initialize, read, save } from "./files.ts";

export type SettingsContext = {
  cwd?: string;
  home?: string;
  jrHome?: string;
  env?: Record<string, string | undefined>;
  profile?: string;
};
export type SettingsDefaults = Record<string, () => unknown>;

// 分层只关心候选来源和覆盖关系。表达式语法、发现额外文件和实际取值由入口选择。
type ValueSource = {
  file: string; provides: string[]; load: "first" | "each";
  prepare(root: string, validate: (output: Values) => void): () => Promise<Values>;
};

type ValueSources = {
  schema: Values;
  decode(text: string): Json | undefined;
  inline(file: string, field: string, value: Values): ValueSource | undefined;
  files(file: string): ValueSource[];
};

function fixedRoot(path: string) {
  // Windows 上只有根分隔符的路径仍取决于调用目录所在盘符。
  return isAbsolute(path) && (process.platform !== "win32" || parse(path).root.length > 1);
}

function paths(id: string, { cwd = process.cwd(), home = homedir(), jrHome, env = process.env, profile }: SettingsContext,
  requiresAbsoluteRoot: (scope: Scope, shared: boolean) => boolean) {
  if (profile !== undefined && (typeof profile !== "string" || !/^[\w-]{1,64}$/.test(profile) || isDeviceName(profile))) {
    throw Error("profile 需要有效配置名，只允许 1–64 位字母、数字、下划线或连字符");
  }
  const globalHome = jrHome ?? (env.JR_HOME || undefined);
  const root = globalHome ?? join(home, ".jr");
  const roots = {
    global: absolute(cwd, root, "settings"),
    user: absolute(cwd, home, ".config/jr/settings"),
    directory: absolute(cwd, ".jr-settings"),
  };
  if (!relative(roots.global, roots.user)) throw Error("JR_HOME 的全局设置目录与用户设置目录重叠");
  const name = profile === undefined ? "settings" : join("profiles", profile);
  function location(scope: Scope, shared: boolean) {
    if (scope !== "directory") {
      const anchor = scope === "global" ? globalHome ?? home : home;
      if (!fixedRoot(anchor) && requiresAbsoluteRoot(scope, shared)) {
        const setting = scope === "global" && globalHome !== undefined ? "JR_HOME" : "用户主目录";
        throw Error(scope + "：该层含不允许目录来源的字段，" + setting + "须使用绝对路径");
      }
    }
    // 插件标识不能以点开头，共用文件及其写入锁不会与专属目录同名。
    const base = shared ? join(roots[scope], ".shared") : join(roots[scope], id, name);
    return { file: base + ".yaml", schemaFile: base + ".schema.json" };
  }
  return { home, root, location };
}

// 删除只在能完整保留其他节点和注释时进行；复杂 YAML 留给编辑器处理。
function remove(file: string, text: string, field: string, expected: Values) {
  const { contents, directives } = parseDocument(text, { prettyErrors: false, uniqueKeys: false });
  const unsafe = Error(file + "：无法保留原有字段或注释，请用 edit 修改");
  if (!isMap(contents)) throw unsafe;
  const index = contents.items.findIndex(pair => isScalar(pair.key) && pair.key.value === field);
  const pair = contents.items[index];
  if (!pair || !isNode(pair.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range) throw unsafe;
  let start = pair.key.range[0];
  let end = pair.value.range[2];
  if (contents.flow) {
    end = pair.value.range[1];
    if (contents.items.length > 1) {
      if (index < contents.items.length - 1) {
        const next = contents.items[index + 1].key;
        if (!isNode(next) || !next.range || !/^\s*,\s*$/.test(text.slice(end, next.range[0]))) throw unsafe;
        end = next.range[0];
      } else {
        const prev = contents.items[index - 1].value;
        if (!isNode(prev) || !prev.range || !/^\s*,\s*$/.test(text.slice(prev.range[1], start))) throw unsafe;
        start = prev.range[1];
      }
    }
  } else {
    let line = text.lastIndexOf("\n", start - 1) + 1;
    if (line === 0 && text.startsWith("\uFEFF")) line++;
    if (!/^[ \t]*$/.test(text.slice(line, start))) throw unsafe;
    start = line;
  }
  const removed = text.slice(start, end);
  // 普通标量中引号内或紧邻文字的 # 是值，不是注释。多行块保持保守检查。
  if (removed.includes("#") && (!isScalar(pair.value) || pair.value.type === "BLOCK_LITERAL"
    || pair.value.type === "BLOCK_FOLDED" || text.slice(start, pair.key.range[0]).includes("#")
    || text.slice(pair.key.range[1], pair.value.range[0]).includes("#")
    || text.slice(pair.value.range[1], end).includes("#"))) throw unsafe;
  const emptyDocument = !contents.flow && contents.items.length === 1 && (directives?.docStart || directives?.docEnd);
  const replacement = emptyDocument ? "{}" + (removed.match(/\r?\n$/)?.[0] ?? "") : "";
  const next = text.slice(0, start) + replacement + text.slice(end);
  if (!isDeepStrictEqual(parseLayer(file, next), expected)) throw unsafe;
  return next;
}

function key(name: string) {
  return /^[a-z_][\w-]*$/i.test(name) && !/^(null|true|false)$/i.test(name) ? name : JSON.stringify(name);
}

function template(schemaFile: string, properties: Values) {
  const lines = ["# yaml-language-server: $schema=./" + basename(schemaFile)];
  for (const [name, field] of Object.entries(properties)) {
    if (!object(field)) continue;
    const hints = [field.description, field.type,
      Array.isArray(field.required) ? "必填 " + field.required.join("、") : "",
      field.default !== undefined ? "默认 " + JSON.stringify(field.default) : "",
      Array.isArray(field.examples) ? "示例 " + field.examples.map(v => JSON.stringify(v)).join("、") : "",
      field.minimum !== undefined ? "≥ " + field.minimum : "",
      field.maximum !== undefined ? "≤ " + field.maximum : "",
      field.enum ? "可选 " + JSON.stringify(field.enum) : "",
    ].filter(Boolean).join("，");
    if (hints) lines.push("# " + hints.replace(/[\r\n]+/g, " "));
    const example = Array.isArray(field.examples) ? field.examples[0] : undefined;
    const value = Object.hasOwn(field, "default") ? field.default : example;
    lines.push("# " + key(name) + ":" + (value === undefined ? "" : " " + JSON.stringify(value)));
  }
  return lines.join("\n") + "\n";
}

function parseLayer(file: string, text: string): Values {
  if (text.split(/\r?\n/).every(line => /^\uFEFF?[ \t]*(?:#.*)?$/su.test(line))) return {};
  let values: Json;
  try {
    values = parseYaml(text);
  } catch {
    throw Error(file + "：需要单份有效的 YAML 设置，检查语法、重复键、标签和别名");
  }
  if (!object(values)) throw Error(file + "：设置必须是字段对象");
  return values;
}

// 只替换目标节点的源文本，避免重新序列化整份 YAML 时改写注释、引号或其他字段。
function patch(file: string, text: string, field: string, expected: Values) {
  const { contents } = parseDocument(text, { prettyErrors: false, uniqueKeys: false });
  const node = isMap(contents) && contents.get(field, true);
  const encoded = JSON.stringify(expected[field]);
  const unsafe = Error(file + "：无法保留原有字段或注释，请用 edit 修改");
  let next: string;
  if (isNode(node) && node.range) {
    const [start, end] = node.range;
    const source = text.slice(start, end);
    if (source.includes("#") && (!isScalar(node) || source.includes("\n"))) throw unsafe;
    const replacement = start === end ? " " + encoded + " " : encoded;
    next = text.slice(0, start) + replacement + (source.match(/\r?\n$/)?.[0] ?? "") + text.slice(end);
  } else if (isMap(contents) && contents.flow && contents.range) {
    const start = contents.range[0] + 1;
    next = text.slice(0, start) + key(field) + ": " + encoded + (contents.items.length ? ", " : "") + text.slice(start);
  } else {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    next = text + (text && !text.endsWith("\n") ? eol : "") + key(field) + ": " + encoded + eol;
  }
  if (!isDeepStrictEqual(parseLayer(file, next), expected)) throw unsafe;
  return next;
}

export function sharedSettings(declarations: readonly unknown[], context: SettingsContext, sources?: ValueSources) {
  if (context.profile !== undefined) throw Error("共用设置不能指定 profile");
  return settings(sharedDeclaration(declarations), context, { shared: true, sources });
}

type Options = { shared?: boolean; sources?: ValueSources; defaults?: never } | {
  shared?: never; sources?: never; defaults?: SettingsDefaults;
};

type Request = ValueSource & { scope: Scope; common: boolean; consumes: string[]; inline?: string };

function filterFields(values: Values, permits: (name: string) => boolean) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => permits(name)));
}

function needed(wanted: Set<string>, values: Values, requests: Request[] = []) {
  // 非对象整体替换；内联字段必定给出完整值或失败，因此同层文件请求和低层都不再补它。
  for (const [name, value] of Object.entries(values)) if (!object(value)) wanted.delete(name);
  return requests.flatMap(item => {
    const consumes = item.consumes.filter(name => wanted.has(name));
    if (item.inline !== undefined) wanted.delete(item.inline);
    return consumes.length ? [{ ...item, consumes }] : [];
  });
}

async function resolveRequests(
  root: string, contract: ReturnType<typeof compileSettings>, stack: Layer[], pending: Map<string, Request[]>,
) {
  if (!fixedRoot(root)) throw Error("JR_HOME：动态设置需要绝对的全局项目根");
  function prepare(item: Request) {
    const { scope, common, file, consumes } = item;
    const read = item.prepare(root, output => {
      const values = common ? filterFields(output, name => contract.isShared(name) && contract.permits(name, scope)) : output;
      contract.validate(scope, values, file);
    });
    return { file, consumes, read };
  }
  // 在等待高层之前固定各候选的版本。迟到的旧读取不能重新登记低层的旧版本。
  const groups = Array.from(pending, ([source, items]) => ({ source, items: items.map(prepare) }));
  const dynamic = new Map<string, Layer[]>();
  const covered = new Set<string>();
  for (const { source, items } of groups) {
    // 同层已按字段去重。低层只在高层没有给出完整替换值时才执行。
    const loaded = await Promise.all(items.filter(item => item.consumes.some(name => !covered.has(name))).map(async item => {
      const raw = await item.read();
      const consumes = new Set(item.consumes);
      return { source: item.file, values: filterFields(raw, name => consumes.has(name) && !covered.has(name)) };
    }));
    for (const { values } of loaded) {
      for (const [name, value] of Object.entries(values)) if (!object(value)) covered.add(name);
    }
    dynamic.set(source, loaded);
  }
  return stack.flatMap(layer => [...(dynamic.get(layer.source) ?? []), layer]);
}

export function settings(declaration: unknown, context: SettingsContext, { shared = false, sources, defaults }: Options) {
  const contract = compileSettings(declaration);
  const { id } = contract;
  const { profile, env = process.env } = context;
  const { home, root, location } = paths(id, context, contract.requiresAbsoluteRoot);

  type Input = string | string[] | Values;
  const fields = new Set(contract.fields);
  const getters = Object.entries(defaults ?? {});
  for (const [name, get] of getters) {
    if (!fields.has(name) || contract.isSecret(name) || typeof get !== "function") {
      throw Error("settings：默认取值函数只允许用于已声明的非凭据字段");
    }
  }

  function allowsInline(scope: Scope, name: string) {
    return scope !== "directory" && contract.permits(name, scope) && !contract.isSecret(name) && contract.excludesObject(name);
  }

  function withExpressions(scope: Scope, layer: ReturnType<typeof contract.fileSchema>) {
    if (sources) {
      for (const [name, rule] of Object.entries(layer.properties)) {
        if (allowsInline(scope, name)) layer.properties[name] = { anyOf: [rule, structuredClone(sources.schema)] };
      }
    }
    return layer;
  }

  // 写入时只检查本文件。预检和读取还要查看同层的其他来源。
  function split(file: string, scope: Scope, common: boolean, input: Values, includeFiles: boolean) {
    const requests: Request[] = [];
    let values = input;
    if (!sources || scope === "directory") return { values, requests };
    for (const [name, value] of Object.entries(input)) {
      if (!object(value) || common && !contract.isShared(name) || !allowsInline(scope, name)) continue;
      const item = sources.inline(file, name, value);
      if (!item) continue;
      if (values === input) values = { ...input };
      delete values[name];
      requests.push({ ...item, scope, common, consumes: [name], inline: name });
    }
    if (includeFiles) {
      for (const item of sources.files(file)) {
        // 共用文件可服务多个插件，延续静态共用层的字段和来源过滤。
        const consumes = common ? item.provides.filter(name => contract.isShared(name) && contract.permits(name, scope))
          : item.provides;
        if (consumes.some(name => !contract.permits(name, scope) || contract.isSecret(name))) {
          throw Error(item.file + "：提供了未知、未授权或凭据字段");
        }
        if (consumes.length) requests.push({ ...item, scope, common, consumes });
      }
    }
    if (requests.length && !fixedRoot(scope === "global" ? root : home)) throw Error(scope + "：动态设置来源需要绝对路径");
    return { values, requests };
  }

  function selected(scope: Scope, checking = false) {
    contract.checkScope(scope);
    const { file } = location(scope, shared);
    const original = read(file);
    const permits = (name: string) => contract.permits(name, scope);
    if (!shared && profile !== undefined && original === undefined && !checking) {
      throw Error(file + "：未找到指定的 profile，请先 init");
    }
    function check(input: Values) {
      const managed = shared ? filterFields(input, checking ? contract.isShared : permits) : input;
      const layer = split(file, scope, shared, managed, checking);
      if (!shared && profile !== undefined && original === undefined && !layer.requests.length) {
        throw Error(file + "：未找到指定的 profile，请先 init");
      }
      contract.validate(scope, layer.values, file + "：" + scope);
      return layer;
    }
    return { file, check, permits, original, text: original ?? "" };
  }

  function argumentsFor(input?: Input, explicit?: Values) {
    if (typeof input !== "string" && !Array.isArray(input)) return { explicit: input === undefined ? explicit : input };
    const selected = typeof input === "string" ? [input] : input;
    const chosen = new Set(selected);
    if ([...chosen].some(name => !fields.has(name))) throw Error("settings：选择了未知字段");
    if (chosen.size !== selected.length) throw Error("settings：字段选择重复");
    return { selected: chosen, explicit };
  }

  function plan(input?: Input, explicitArg?: Values) {
    const { selected, explicit } = argumentsFor(input, explicitArg);
    const layers: Partial<Record<Scope, Values>> = {};
    const sharedLayers: Partial<Record<Scope, Values>> = {};
    const requests = new Map<string, Request[]>();
    let hasProfile = false;
    function take(scope: Scope, common: boolean) {
      if (!contract.hasFields(scope, common)) return;
      const { file } = location(scope, common);
      const text = read(file);
      const { values, requests: found } = split(file, scope, common, text === undefined ? {} : parseLayer(file, text), true);
      if (text !== undefined) (common ? sharedLayers : layers)[scope] = values;
      if (found.length) requests.set(layerSource(scope, common), found);
      if (!common && (text !== undefined || found.length)) hasProfile = true;
    }
    if (!shared) for (const scope of scopes) take(scope, false);
    if (!shared && profile !== undefined && !hasProfile) throw Error("未找到指定的 profile，请先 init");
    for (const scope of scopes) take(scope, true);
    const stack = contract.prepare(layers, env, explicit, sharedLayers);
    // 普通函数只补全缺失字段，不解释文件里的值，也不把其他字段传入函数。
    const missing = getters.filter(([name]) => (!selected || contract.coupled || selected.has(name))
      && !stack.some(layer => Object.hasOwn(layer.values, name)));
    const pending = new Map<string, Request[]>();
    if (requests.size) {
      const wanted = new Set(selected && !contract.coupled ? selected : fields);
      for (const { source, values } of stack.toReversed()) {
        const items = needed(wanted, values, requests.get(source));
        if (items.length) pending.set(source, items);
      }
    }
    if (pending.size || missing.length) {
      // 只计入本次可采纳的输出。文件请求可能省略字段，取值后仍须校验完整结果。
      const possible = new Set(missing.map(([name]) => name));
      for (const items of pending.values()) {
        for (const item of items) for (const name of item.consumes) possible.add(name);
      }
      contract.checkRequired(stack, selected, possible);
    }
    return { stack, selected, pending, missing };
  }

  function describe({ file, provides, load }: Request) {
    return { file, provides, load };
  }

  function inspect(input?: Input, explicit?: Values) {
    const { stack, selected, pending, missing } = plan(input, explicit);
    return {
      ...contract.finish(stack, selected, pending.size > 0 || missing.length > 0),
      requests: [...pending.values()].flat().map(describe),
      ...(missing.length && { defaults: missing.map(([name]) => name) }),
    };
  }

  function resolveSync(input?: Input, explicit?: Values) {
    const { stack, selected, pending, missing } = plan(input, explicit);
    if (pending.size || missing.length) throw Error("settings：所选字段需要动态取值，请使用异步 resolve()");
    return contract.finish(stack, selected);
  }

  async function resolve(input?: Input, explicit?: Values) {
    const { stack, selected, pending, missing } = plan(input, explicit);
    if (missing.length) {
      const entries = await Promise.all(missing.map(async ([name, get]) => [name, await get()]));
      stack.unshift({ source: "default", values: contract.defaultValues(Object.fromEntries(entries)) });
    }
    const layers = pending.size ? await resolveRequests(root, contract, stack, pending) : stack;
    return contract.finish(layers, selected);
  }

  return {
    id,
    schema: (scope: Scope) => withExpressions(scope, contract.fileSchema(scope)),
    async init(scope: Scope) {
      const layer = contract.fileSchema(scope);
      const { file, schemaFile } = location(scope, shared);
      const text = template(schemaFile, layer.properties);
      initialize(file, text, schemaFile, JSON.stringify(withExpressions(scope, layer), null, 2) + "\n");
      return { file, schemaFile };
    },
    async set(scope: Scope, field: string, text: string) {
      const { file, check, original, text: current } = selected(scope);
      const values = parseLayer(file, current);
      const expression = allowsInline(scope, field) ? sources?.decode(text) : undefined;
      const expected = contract.update(scope, values, field, text, file + "：" + scope, expression);
      check(expected);
      save(file, original, patch(file, current, field, expected));
      return { file };
    },
    async unset(scope: Scope, field: string) {
      const { file, check, permits, original, text } = selected(scope);
      if (!permits(field)) throw Error("settings：未知字段或不允许从此来源设置");
      const values = parseLayer(file, text);
      if (!Object.hasOwn(values, field)) return { file, changed: false };
      const expected = { ...values };
      delete expected[field];
      check(expected);
      save(file, original, remove(file, text, field, expected));
      return { file, changed: true };
    },
    async edit(scope: Scope) {
      const { file, check, permits, original, text } = selected(scope);
      const { editDraft } = await import("./editor.ts");
      const next = await editDraft(file, text);
      if (next === undefined || next === text) return { file, changed: false };
      const after = parseLayer(file, next);
      if (shared) {
        // 当前未发现的插件字段、或当前层不归此声明管理的字段，可以留在草稿中，但不能增删改值。
        const protectedFields = (values: Values) => filterFields(values, name => !permits(name));
        if (!isDeepStrictEqual(protectedFields(parseLayer(file, text)), protectedFields(after))) {
          throw Error(file + "：不能增删改当前声明在此层不管理的字段");
        }
      }
      check(after);
      save(file, original, next);
      return { file, changed: true };
    },
    async check(scope?: Scope) {
      if (scope === undefined) {
        const inspected = inspect();
        if (inspected.defaults) return { ok: false, defaults: inspected.defaults };
        if (inspected.requests.length) return { ok: false, requests: inspected.requests };
        return { ok: true };
      }
      const { file, check, text } = selected(scope, true);
      // 单层检查报告本声明字段放错层；未发现插件的字段仍不由当前声明校验。
      const { values, requests } = check(parseLayer(file, text));
      const pending = needed(new Set(fields), values, requests);
      if (pending.length) return { ok: false, scope, file, requests: pending.map(describe) };
      return { ok: true, scope, file };
    },
    resolve,
    resolveSync,
    inspect,
  };
}
