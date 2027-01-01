import { expect, it } from 'vitest';
import { wrapRawMultilineJson } from './rawJsonMarkdown';

it('fences a reply that is only multi-line JSON without changing its characters', () => {
  const list = '[\n  {\n    "big": 12345678901234567890,\n    "price": 1.10\n  }\n]';
  expect(wrapRawMultilineJson(`${list}\n`)).toBe(`\`\`\`json\n${list}\n\`\`\``);
  expect(wrapRawMultilineJson('{\r\n  "code": "```js"\r\n}')).toBe('````json\n{\n  "code": "```js"\n}\n````');
});

it.each([
  '{"text": "partial", "id": 7}',
  '```json\n{\n  "a": 1\n}\n```',
  'Payload:\n{\n  "a": 1\n}',
  '{\n  "a": 1,\n  "b":',
  '[see\nthis]',
])('leaves %j alone', (text) => {
  expect(wrapRawMultilineJson(text)).toBe(text);
});

it('wraps JSON that holds very many backticks', () => {
  const json = `{\n  "code": "${'` '.repeat(300_000)}"\n}`;
  expect(wrapRawMultilineJson(json)).toBe(`\`\`\`json\n${json}\n\`\`\``);
});
