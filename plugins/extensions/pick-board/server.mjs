import { hash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";
import { pipeline } from "node:stream/promises";
import { answer, check, feedback, fields, progress } from "./model.mjs";
import { imageInfo, mime } from "./sources.mjs";
import { load, update } from "./store.mjs";

const assets = {
  "": "text/html; charset=utf-8", "board.css": "text/css", "board.js": "text/javascript",
  "annotations.js": "text/javascript", "viewer.js": "text/javascript",
};

function snapshot({ doc, state }, params) {
  const open = Object.values(state.groups).every(group => group.mode === "open");
  const enabled = key => params.has(key) ? params.get(key) === "1" : open;
  const source = enabled("source");
  const ai = enabled("ai");
  return {
    ...progress(doc, state), title: state.title, note: state.note, source, ai,
    groups: Object.entries(state.groups).map(([id, group]) => ({
      ...group, id, answer: answer(group), ai: ai ? group.ai : "",
      items: Object.entries(group.items).map(([id, item]) => ({
        id, title: group.mode === "open" || source ? item.title : "",
        source: source ? item.source : "", ai: ai ? item.ai : "",
        body: item.body, edit: item.edit, editable: item.editable, custom: item.custom,
        mark: item.mark, tags: item.tags, note: item.note, annotations: item.annotations,
        images: item.images.map((image, index) => {
          const { stamp, status } = imageInfo(image);
          const version = stamp ? hash("sha256", stamp, "base64url").slice(0, 16) : "missing";
          return { url: "./image/" + id + "/" + index + "?v=" + version, status, file: source ? image.file : "" };
        }),
      })),
    })),
  };
}

async function json(req) {
  check(/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]), "需要 JSON 请求", 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 1024 * 1024, "请求超过 1 MiB", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("请求不是合法 JSON"), { status: 400 });
  }
}

function send(res, result, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(result));
}

async function stream(res, file, type) {
  const input = createReadStream(file);
  // 打开成功后才写响应头；文件缺失时仍能返回 404，不向浏览器泄露路径。
  await once(input, "open");
  res.writeHead(200, { "Content-Type": type });
  await pipeline(input, res);
}

async function route(req, res, links) {
  const host = "127.0.0.1:" + req.socket.localPort;
  const origin = "http://" + host;
  const headers = req.headers;
  check(headers.host === host && (!headers.origin || headers.origin === origin), "仅允许本机同源访问", 403);
  const url = new URL(req.url, origin);
  check(url.origin === origin, "无效请求地址", 403);
  const get = req.method === "GET";
  if (get && url.pathname === "/health") return send(res, { service: "pick-board/1" });
  if (req.method === "POST" && url.pathname === "/register") {
    check(!headers.origin && !headers["sec-fetch-site"] && headers["x-pick-board"] === "1", "仅允许本机命令注册", 403);
    const input = await json(req);
    fields(input, ["mapFile", "batchId"], "注册");
    const { mapFile, batchId } = input;
    check(typeof mapFile === "string" && isAbsolute(mapFile) && typeof batchId === "string", "需要映射绝对路径和批次标识");
    const file = await realpath(mapFile);
    load(file, { batchId });
    const id = randomBytes(16).toString("base64url");
    links.set(id, { file, batchId });
    return send(res, { id, pid: process.pid });
  }
  const match = /^\/b\/([\w-]+)\/(.*)$/.exec(url.pathname);
  const entry = match && links.get(match[1]);
  check(entry, "链接无效，请用映射重新打开", 404);
  const { file, batchId } = entry;
  const name = match[2];
  if (get && Object.hasOwn(assets, name)) {
    return stream(res, new URL("./web/" + (name || "index.html"), import.meta.url), assets[name]);
  }
  if (get && name === "state") return send(res, snapshot(load(file, { batchId }), url.searchParams));
  if (req.method === "POST" && name === "save") {
    const input = await json(req);
    fields(input, ["version", "changes"], "保存");
    check(Number.isSafeInteger(input.version), "需要保存版本 version");
    const result = await update(file, { batchId, version: input.version }, "user",
      (state, version) => feedback(state, version, input.changes));
    return send(res, snapshot(result, url.searchParams));
  }
  const image = /^image\/(M\d+)\/(\d+)$/.exec(name);
  if (get && image) {
    const { state } = load(file, { batchId });
    const group = Object.values(state.groups).find(group => Object.hasOwn(group.items, image[1]));
    const original = group?.items[image[1]].images[Number(image[2])];
    check(original && imageInfo(original).status !== "missing", "原图不可用", 404);
    return stream(res, original.file, mime(original.file));
  }
  check(false, "不存在此接口", 404);
}

export function serve(port) {
  const links = new Map();
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    route(req, res, links).catch(error => {
      if (res.headersSent) return res.destroy();
      const status = error.status ?? (error.code === "ENOENT" ? 404 : 500);
      send(res, { error: error.status ? error.message : status === 404 ? "资源不存在" : "映射或文件不可用，请用命令核对" }, status);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.main) {
  try {
    const server = await serve(Number(process.argv[2]));
    process.send?.({ port: server.address().port });
  } catch (error) {
    if (process.send) process.send({ error: error.code });
    else console.error("启动 Pick Board 失败：" + error.message);
    process.exitCode = 1;
  }
}
