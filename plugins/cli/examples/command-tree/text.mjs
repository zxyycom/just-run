export function count({ text }) {
  return Array.from(text.trim()).length;
}

export function format({ text, upper }) {
  const title = text.trim();
  return (upper ? title.toUpperCase() : title) + "\n";
}
