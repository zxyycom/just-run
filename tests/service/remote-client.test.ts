import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { promisify } from "node:util";
import { object } from "@just-run/contracts/values";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

test("仓外只按 Remote 生产依赖提交和查单；Runtime 按地址调用也不需要 Service", async t => {
  const { path, home, file, cleanup } = await projectWorkspace(t);
  const app = file("app");
  const packages = new Map<string, string>();
  async function link(dir: string, id: string, source: string) {
    const dest = join(dir, "node_modules", id);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(source, dest, "junction");
  }
  // 保留源码相对布局；只有各包自己声明的生产链接才可见。
  async function install(directory: string, selected?: string[]) {
    const source = join(import.meta.dirname, "../../plugins", directory);
    const target = file("plugins/" + directory);
    await cp(source, target, {
      recursive: true, filter: item => !["node_modules", "benchmarks", "consumer", "examples", "docs"].includes(basename(item)),
    });
    const pkg: unknown = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    assert(object(pkg) && pkg.name === "@just-run/" + basename(directory), directory);
    const { dependencies = {}, optionalDependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = pkg;
    assert(object(dependencies) && object(optionalDependencies) && object(peerDependencies) && object(peerDependenciesMeta));
    for (const id of Object.keys(peerDependencies)) {
      const meta = peerDependenciesMeta[id];
      assert(object(meta) && meta.optional === true, directory + " 要求安装 " + id);
    }
    const declared = { ...dependencies, ...optionalDependencies };
    for (const id of selected ?? Object.keys(declared)) {
      const ref = declared[id];
      assert(typeof ref === "string", directory + " 未声明 " + id);
      if (id.startsWith("@just-run/")) {
        assert(ref.startsWith("link:"));
        const dependency = resolve(target, ref.slice(5));
        assert.equal(packages.get(id), dependency, directory + " 链接错误或多出依赖 " + id);
        await link(target, id, dependency);
      } else {
        await link(target, id, await realpath(join(source, "node_modules", id)));
      }
    }
    packages.set(pkg.name, target);
  }

  const requests: unknown[] = [];
  const address = await clientEndpoint(cleanup, async (req, res) => {
    res.setHeader("X-Just-Run-Instance", "desk");
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "desk", admin: false, executionControl: 1 }));
    }
    if (req.url === "/slots") {
      requests.push([req.method, req.url, req.headers["x-just-run-slots"]]);
      return res.end(JSON.stringify({ count: ["/from"], show: ["/src"] }));
    }
    const id = req.url?.split("/")[2];
    const put = req.method === "PUT";
    requests.push(put ? ["PUT", req.url, await json(req)] : [req.method, req.url]);
    if (put && id === "lost") return res.destroy();
    const executionId = id === "changed" && !put ? "other" : "original";
    const status = put ? "queued" : "done";
    const result = !put && id !== "missing" ? 5 : undefined;
    res.end(JSON.stringify({
      id, submissionId: "accepted-" + id, status,
      items: [{ id: "default", action: "count", taskId: "task", executionId, status, result }],
    }));
  });

  async function run(script: string) {
    const entry = join(app, script);
    await copyFile(join(import.meta.dirname, "fixtures", script), entry);
    await promisify(execFile)(process.execPath, ["--no-global-search-paths", entry, address], {
      cwd: app, env: { HOME: home, USERPROFILE: home, JR_HOME: file("jr"), SystemRoot: process.env.SystemRoot,
        TMPDIR: path, TMP: path, TEMP: path },
      windowsHide: true, timeout: 15_000,
    });
  }
  for (const dir of ["contracts", "dsl", "schema", "service/remote"]) await install(dir);
  await link(app, "@just-run/remote", file("plugins/service/remote"));
  await run("remote.mjs");
  const slots = ["GET", "/slots", "opaque"];
  assert.deepEqual(requests.splice(0), [
    slots, ["PUT", "/jobs/data", {
      defs: { label: { $file: "data" } },
      run: { $count: { literal: { $ref: "#/defs/label" } } }, schedule: { limits: { cpu: 1 } },
    }],
    ["GET", "/jobs/data"], ["GET", "/jobs/missing"],
    slots, ["PUT", "/jobs/ref", {
      run: { $show: { label: { $file: "data" }, src: { $ref: "#/schedule/limits/cpu" } } },
      schedule: { limits: { cpu: 1 } },
    }],
    slots, slots, slots, // 引用带入的文件、eagle 和 library 仅查槽，不能补件或发单。
  ]);

  await install("runtime", ["@just-run/contracts", "@just-run/remote"]);
  await link(app, "@just-run/runtime", file("plugins/runtime"));
  await run("runtime-remote.mjs");
  const job = { run: { $count: "hello" } };
  assert.deepEqual(requests, [
    ["PUT", "/jobs/ok", job], ["GET", "/jobs/ok"],
    ["PUT", "/jobs/changed", job], ["GET", "/jobs/changed"],
    ["PUT", "/jobs/lost", job], ["GET", "/jobs/lost"], slots,
  ]);
});
