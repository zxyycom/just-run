import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { listen } from "../../support/loopback.ts";

// 客户端用例会故意断开或不回包。读请求失败时关闭连接，清理时把原错误交回测试。
export async function clientEndpoint(
  cleanup: AsyncDisposableStack, respond: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>,
) {
  const responses: Promise<unknown>[] = [];
  cleanup.defer(async () => { await Promise.all(responses); });
  const server = cleanup.use(createServer((req, res) => {
    res.setHeader("X-Just-Run", "1");
    const response = respond(req, res);
    responses.push(response);
    void response.catch(() => res.destroy());
  }));
  cleanup.defer(() => server.closeAllConnections());
  return listen(server);
}
