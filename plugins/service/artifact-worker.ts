import { readArtifactRuntime } from "@just-run/declarations/artifact";
import { withRuntime } from "@just-run/sources/release";

// 单文件的 worker 直接启动，不经过命令入口。导入服务前先确定本制品的版本。
const version = await readArtifactRuntime(import.meta.filename);
await withRuntime(version, () => import("./child.ts"));
