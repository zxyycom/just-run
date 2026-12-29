import { digest } from "@just-run/contracts/json";
import type { Json } from "@just-run/contracts/values";
import { fragmentImports, selectCommands } from "@just-run/declarations/commands";
import type { CommandSource } from "@just-run/declarations/manifest";
import { commandFragment } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";

type FragmentFile = { source: string; file: string; onRead?: (path: string) => void };

// 交付副本只从自己的目录取值。诊断指向作者能修改的清单和指针。
function fragment(raw: Json, pointer: string, { source, file, onRead }: FragmentFile) {
  try {
    return commandFragment(raw, pointer, file, undefined, onRead);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "声明无效";
    throw new Error(source + pointer + "：无法展开挂载片段，" + reason, { cause });
  }
}

// 清单正文不含 defs。只沿已选的本地项目绑定查找实际挂载的命令片段。
export function deliveryFragments() {
  type Locals = ReadonlyMap<string, string>;
  const links = new Map<string, Locals>();
  const pending = new Map<string, Set<string>>();
  const expected = new Map<string, Map<string, string>>();

  function include(locals: Locals, imports: ReturnType<typeof fragmentImports>) {
    for (const [alias, { pointers }] of imports) {
      const file = locals.get(alias);
      if (!file) continue;
      for (const pointer of pointers) {
        if (expected.get(file)?.has(pointer)) continue;
        let selected = pending.get(file);
        if (!selected) pending.set(file, selected = new Set());
        selected.add(pointer);
      }
    }
  }

  function add(owner: Pick<CommandSource, "file" | "cli">, locals: Locals) {
    if (!locals.size) return;
    links.set(owner.file, locals);
    include(locals, selectCommands(owner).imports);
  }

  async function capture({ visit }: { visit?(file: string, pointer: string, value: Json): void } = {}) {
    // 片段还可能挂载其他项目的片段。按提供方和指针去重，只保留展开结果的摘要。
    for (const [file, pointers] of pending) {
      const raw = await readDocument(file);
      const locals = links.get(file);
      let digests = expected.get(file);
      if (!digests) expected.set(file, digests = new Map());
      for (const pointer of pointers) {
        const value = fragment(raw, pointer, { source: file, file });
        digests.set(pointer, digest(value));
        visit?.(file, pointer, value);
        if (locals) include(locals, fragmentImports(file, value));
      }
      pending.delete(file);
    }
    links.clear();
  }

  async function check(input: FragmentFile & { raw?: Json }) {
    const digests = expected.get(input.source);
    if (!digests) return;
    const doc = input.raw ?? await readDocument(input.file);
    for (const [pointer, before] of digests) {
      if (digest(fragment(doc, pointer, input)) !== before) {
        throw new Error(input.source + pointer + "：挂载的命令片段已改变，请核对引用目标");
      }
    }
  }
  return { add, capture, check, files: () => expected.keys() };
}
