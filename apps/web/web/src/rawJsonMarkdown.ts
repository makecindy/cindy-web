export function wrapRawMultilineJson(content: string): string {
  const trimmed = content.trim();
  if (!/^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(trimmed) || !/[\r\n]/.test(trimmed)) return content;
  try {
    JSON.parse(trimmed);
  } catch {
    return content;
  }
  const body = trimmed.replace(/\r\n?/g, '\n');
  const longestRun = (body.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 2);
  const fence = '`'.repeat(longestRun + 1);
  return `${fence}json\n${body}\n${fence}`;
}
