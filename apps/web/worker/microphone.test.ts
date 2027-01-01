import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleProxyRequest } from './index.ts';
import { buildSandboxHostJs } from './routes/sandbox.ts';

const ORIGIN = 'https://cindy.example';
const SANDBOX = 'https://sandbox.cindy.example';
const WEB = path.resolve(import.meta.dirname, '../web');

const policyOf = async (url: string) => {
  const response = await handleProxyRequest(new Request(url), {
    PUBLIC_ORIGIN: ORIGIN,
    SANDBOX_ORIGIN: SANDBOX,
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
  });
  return response.headers.get('permissions-policy');
};

describe('the microphone', () => {
  it('is open to the app itself and to nothing else', async () => {
    expect(await policyOf(`${ORIGIN}/`)).toContain('microphone=(self)');
    const policies = readFileSync(path.join(WEB, 'public/_headers'), 'utf8').match(/microphone=\S*/g);
    expect(policies).toEqual(['microphone=(self),']);
  });

  it('stays closed on the sandbox', async () => {
    for (const file of ['host.html', 'host.js', 'missing']) {
      expect(await policyOf(`${SANDBOX}/sandbox/${file}`)).toContain('microphone=()');
    }
    expect(buildSandboxHostJs(ORIGIN)).toContain("microphone 'none'");
  });

  it('stays closed in every embedded frame', () => {
    const open: string[] = [];
    let frames = 0;
    for (const file of readdirSync(path.join(WEB, 'src'), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      const source = readFileSync(path.join(WEB, 'src', file), 'utf8');
      for (const { index } of source.matchAll(/<iframe\s|createElement\('iframe'\)/g)) {
        frames += 1;
        if (!source.slice(index, index + 900).includes("microphone 'none'")) open.push(file);
      }
    }
    expect(frames).toBeGreaterThan(7);
    expect(open).toEqual([]);
  });
});
