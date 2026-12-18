/** Supporting context only. Never change the primary quote or its offsets. */
export function evidenceContext(text: string, start: number, end: number) {
  const from = Math.max(0, start - 8000);
  const before = text.slice(from, start).split("\n");
  const after = text.slice(end, end + 8000).split("\n");
  const row = before.pop()! + text.slice(start, end) + after.shift()!;
  const lines = new Set<string>();
  const table = (s: string) => /\S(?: {2,}|\t+|\s*\|\s*)\S/.test(s);
  if (table(row)) {
    const block = [];
    for (let i = before.length - 1; i >= 0 && table(before[i]); i--) block.unshift(before[i]);
    if (block.length) lines.add(block.find((line) => line.includes("|") === row.includes("|")) ?? block[0]);
    const code = row.trim().split(/ {2,}|\t+|\s*\|\s*/);
    for (const line of before) if (table(line) && code.includes(line.trim().split(/ {2,}|\t+|\s*\|\s*/)[0])) lines.add(line);
  }
  const words = new Set(row.match(/\b[A-Z][\w-]+\b/g) ?? []);
  for (const line of before) {
    const aliases = line.matchAll(/\(([A-Z][A-Z0-9-]+)\)/g);
    for (const [, id] of aliases) if (words.has(id)) lines.add(line);
  }
  for (const line of after) {
    if (/\b(correction|corrected|supersed\w+|substitute|withdrawn|erratum)\b/i.test(line) && [...words].some((w) => line.includes(w)))
      lines.add(line);
  }
  return [...lines].filter((line) => line.length <= 800).slice(0, 8);
}
