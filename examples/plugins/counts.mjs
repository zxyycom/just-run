// 只记录本进程的离线操作，便于手动核对复用和恢复。
export const counts = { eagleKey: 0, uploadKey: 0, read: 0, upload: 0, generate: 0 };
