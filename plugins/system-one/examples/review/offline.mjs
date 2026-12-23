// 配套 offline.yaml：只模拟包裹签收题，不连接网关。
export default function offline({ path, body }) {
  const type = body.questions.arrived?.type;
  if (path === "v4/ai/decision-model" && type === "boolean") {
    return { answers: { arrived: { type, probability: 1 } } };
  }
  if (path === "api/v1/decisions" && type === "noul") {
    return { answers: { arrived: { type, noul: 1 } } };
  }
  throw new Error("请使用 offline.yaml 中的 arrived 判断题和对应的决策协议");
}
