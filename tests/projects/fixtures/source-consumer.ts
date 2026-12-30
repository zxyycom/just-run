import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, readFile, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { object } from "@just-run/contracts/values";
import { projectWorkspace } from "../../support/workspace.ts";

// Actions 和 Settings 的源码消费试验：只给各包连接自己声明的依赖，按阶段补件。
export async function sourceConsumer(t: TestContext) {
  const { path, home, file, put } = await projectWorkspace(t);
  await put("app/package.json", { private: true, type: "module" });
  const app = file("app");
  const plugins = resolve(import.meta.dirname, "../../../plugins");
  const copies = new Map<string, string>();
  async function link(directory: string, name: string, source: string) {
    const target = copies.get(source);
    assert(target, "未准备生产依赖：" + name);
    const location = join(directory, "node_modules", name);
    await mkdir(dirname(location), { recursive: true });
    await symlink(target, location, "junction");
  }
  // 第三方依赖按实际来源只复制一次，不让导入沿链接回到作者的开发树。
  async function copyPackage(source: string, name: string, deferred: string[] = []) {
    const manifest = join(source, "package.json");
    const pkg: unknown = JSON.parse(await readFile(manifest, "utf8"));
    assert(object(pkg) && pkg.name === name, manifest);
    const target = file("packages/" + copies.size);
    copies.set(source, target);
    // 只运行 Node，不准备类型声明和源码映射。
    await cp(source, target, {
      recursive: true,
      filter: item => basename(item) !== "node_modules"
        && !/(?:\.d\.[cm]?ts|\.[cm]?[jt]s\.map)$/.test(item),
    });
    const deps: unknown = pkg.dependencies ?? {};
    assert(object(deps));
    const connect = async (id: string) => {
      const spec = deps[id];
      assert(typeof spec === "string", name + " 未声明 " + id);
      if (id.startsWith("@just-run/")) {
        assert(spec.startsWith("link:") && resolve(source, spec.slice(5)) === join(plugins, basename(id)), id);
        await link(target, id, resolve(source, spec.slice(5)));
      } else {
        const dependency = dirname(createRequire(manifest).resolve(id + "/package.json"));
        if (!copies.has(dependency)) await copyPackage(dependency, id);
        await link(target, id, dependency);
      }
    };
    const pending: string[] = [];
    for (const id of Object.keys(deps)) {
      if (deferred.includes(id)) pending.push(id);
      else await connect(id);
    }
    return async () => {
      for (const id of pending) await connect(id);
    };
  }
  const add = (name: string, deferred?: string[]) => copyPackage(join(plugins, name), "@just-run/" + name, deferred);
  function expose(name: string, from?: string) {
    const directory = from ? copies.get(join(plugins, from)) : app;
    assert(directory, "未准备调用方：" + from);
    return link(directory, "@just-run/" + name, join(plugins, name));
  }
  async function run(script: string, ...args: string[]) {
    await copyFile(join(import.meta.dirname, script), join(app, script));
    execFileSync(process.execPath, ["--no-global-search-paths", script, ...args], {
      cwd: app, timeout: 15_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { HOME: home, USERPROFILE: home, JR_HOME: file("global"), TMPDIR: path, TEMP: path, TMP: path,
        SystemRoot: process.env.SystemRoot },
    });
  }
  return { file, put, add, run, expose };
}
