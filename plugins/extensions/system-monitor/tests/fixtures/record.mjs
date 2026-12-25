import { once } from "node:events";
import { withStore } from "../../store.ts";

await withStore(async store => {
  await store.append("host", 0, 0, { freeBytes: 1024 });
  await store.flush();
  process.send(store.session);
  await once(process, "disconnect");
});
