import semver from "semver";
import { packageName } from "./package-name.ts";
import { isDeviceName } from "@just-run/paths";
import { checkName, object, text } from "@just-run/contracts";

export type ReleaseRef = { release: string; source?: string; version?: string };
type PackageRef = { package: string; optional?: true };
export type DependencyRef = string | ReleaseRef | PackageRef;

export function isPackageRef(ref: DependencyRef): ref is PackageRef {
  return typeof ref !== "string" && "package" in ref;
}

export function isManifestAddress(source: string) {
  return /^https?:/i.test(source) || /\.ya?ml$/i.test(source);
}

function fields<T>(value: T, field: string) {
  if (!object(value)) throw new Error(field + " 需要对象");
  return value;
}

export function registryName(value: unknown, at: string) {
  const name = text(value, at);
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*$/u.test(name) || name.endsWith(".") || isDeviceName(name)) {
    throw new Error(at + "：名称无效，不能是路径或设备名");
  }
  return name;
}

function constraint(value: unknown, at: string) {
  const range = text(value, at);
  if (!semver.validRange(range)) throw new Error(at + "：无效的版本范围 " + range);
  return range;
}

export function dependencyRef(spec: unknown, at: string, local: boolean, alias?: string): DependencyRef | undefined {
  if (typeof spec === "string" && !isManifestAddress(spec) && semver.validRange(spec)) {
    if (!local) throw new Error(at + "：发行依赖需要清单地址");
    return { release: registryName(alias, at), version: constraint(spec, at) };
  }
  if (object(spec)) {
    if ("dev" in spec && typeof spec.dev !== "boolean") throw new Error(at + ".dev：需要布尔值");
    if ("package" in spec) {
      if (!local) throw new Error(at + "：package 仅用于本地使用方，发行依赖需要清单地址");
      if (Object.keys(spec).some(key => key !== "package" && key !== "optional" && key !== "dev")) {
        throw new Error(at + "：package 只允许附加 optional、dev 字段，版本由包管理器选择");
      }
      const ref: PackageRef = { package: packageName(spec.package, at + ".package") };
      if ("optional" in spec) {
        if (spec.optional !== true) throw new Error(at + ".optional：只接受 true");
        ref.optional = true;
      }
      return ref;
    }
    if ("optional" in spec) throw new Error(at + ".optional：只能与 package 一起指定");
    if ("release" in spec || "project" in spec) {
      if ("release" in spec && "project" in spec) throw new Error(at + "：release 与 project 不能同时指定");
      if (!local) throw new Error(at + "：按名称引用项目仅用于本地使用方，发行依赖需要清单地址");
      const key = "release" in spec ? "release" : "project";
      if (Object.keys(spec).some(name => ![key, "source", "version", "dev"].includes(name))) {
        throw new Error(at + "：按名称引用只允许 release 和可选的 version、source、dev");
      }
      const ref: ReleaseRef = { release: registryName(spec[key], at + "." + key) };
      if ("source" in spec) ref.source = registryName(spec.source, at + ".source");
      if ("version" in spec) ref.version = constraint(spec.version, at + ".version");
      return ref;
    }
    if ("native" in spec) {
      if ("module" in spec) throw new Error(at + "：native 与 module 不能并用");
      return;
    }
    if ("source" in spec) throw new Error(at + "：source 只能与 release 一起指定");
    spec = spec.module;
    at += ".module";
  }
  const source = text(spec, at);
  if (isManifestAddress(source)) return source;
}

// 发布和发行清单只接受地址；本地消费者才可以查本机的具名源。
export function dependencies(doc: Record<string, unknown>, file: string): Record<string, string>;
export function dependencies(doc: Record<string, unknown>, file: string, local: true): Record<string, DependencyRef>;
export function dependencies(doc: Record<string, unknown>, file: string, local = false) {
  if (Object.hasOwn(doc, "devPlugins")) {
    throw new Error(file + "：不支持 devPlugins，请把绑定移到 plugins 并设置 dev: true；检查 exports 的公开范围");
  }
  const sources: Record<string, DependencyRef> = Object.create(null);
  if (doc.plugins !== undefined) {
    for (const [alias, spec] of Object.entries(fields(doc.plugins, file + " plugins"))) {
      const at = file + " plugins." + alias;
      checkName(alias, at);
      const source = dependencyRef(spec, at, local, alias);
      if (source) sources[alias] = source;
    }
  }
  return sources;
}

export function defaultActionName(value: unknown, at: string, actions: Record<string, unknown>) {
  if (value === undefined) return;
  const name = text(value, at);
  checkName(name, at);
  if (!Object.hasOwn(actions, name)) throw new Error(at + "：" + name + " 不是 exports.actions 中的公开动作");
  return name;
}
