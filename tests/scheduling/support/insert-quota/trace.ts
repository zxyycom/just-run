export const events: string[] = [];
export let finish: PromiseWithResolvers<void>;

export function reset() {
  events.length = 0;
  finish = Promise.withResolvers<void>();
}
