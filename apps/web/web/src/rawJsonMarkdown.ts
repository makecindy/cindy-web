export function wrapRawMultilineJson(content: string): string {
  const trimmed = content.trim();
  if (!/^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(trimmed) || !/[\r\n]/.test(trimmed)) return content;
  try {
    JSON.parse(trimmed);
  } catch {
    return content;
  }
  const body = trimmed.replace(/\r\n?/g, '\n');
  const longestRun = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  return `${fence}json\n${body}\n${fence}`;
}
