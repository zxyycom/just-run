export function count({text}) {
  return Array.from(text.trim()).length;
}

export function format({text, upper}) {
  const title = text.trim();
  return (upper ? title.toUpperCase() : title) + "\n";
}

export function transform({text, via}, ctx) {
  return ctx.call(via, text.trim());
}

export const upper = text => text.toUpperCase();
export const bracket = text => "(" + text + ")";
