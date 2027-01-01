import { describe, expect, it } from 'vitest';
import { translate } from '../i18n';
import type { MessageKey } from '../i18n/en';
import { canAllowUpdate, describePermission, parsePluginQuestion, type PluginUpdate } from './pluginConsent';

const t = (key: MessageKey, params?: Record<string, string | number>) => translate('en', key, params);
const SOURCE = { kind: 'git' as const, repository: 'github.com/acme/plugins', sourceId: 'a'.repeat(22) };
const UPDATE: PluginUpdate = {
  pluginId: 'market-linear',
  releaseId: 'rel-2',
  version: '2.0.0',
  manifestId: 'linear',
  sourceType: 'git-market',
  source: SOURCE,
};
const consent = (patch: Record<string, unknown> = {}, facts: Record<string, unknown> = {}) => ({
  requestId: 'q1',
  origin: 'custom-market',
  originSource: SOURCE,
  ...patch,
  facts: {
    kind: 'update',
    ghostId: 'linear',
    version: '2.0.0',
    added: [{ key: 'network:host:a.example', kind: 'network', labelKey: 'networkHost', labelArgs: { host: 'a.example' } }],
    removed: [],
    unchangedCount: 3,
    builtinOauthClientChanged: false,
    ...facts,
  },
});
const isAllowable = (raw: unknown, isNew = false) => canAllowUpdate(parsePluginQuestion(raw)!, UPDATE, t, isNew);

describe('the question about an update', () => {
  it('can be allowed when it is about what was chosen', () => {
    expect(isAllowable(consent())).toBe(true);
    expect(isAllowable(consent({ originSourceChanged: true }, { kind: 'install', permissions: [] }))).toBe(true);
  });

  it('can only be allowed for a new plugin when the computer has none either', () => {
    const install = { kind: 'install', permissions: [] };
    expect(isAllowable(consent({}, install), true)).toBe(true);
    expect(isAllowable(consent(), true)).toBe(false);
    expect(isAllowable(consent({ originSourceChanged: true }, install), true)).toBe(false);
    expect(isAllowable(consent({ originSource: undefined }, install), true)).toBe(false);
  });

  it.each([
    ['another plugin', consent({}, { ghostId: 'github' })],
    ['another version', consent({}, { version: '3.0.0' })],
    ['another market', consent({ origin: 'market' })],
    ['another repository', consent({ originSource: { ...SOURCE, repository: 'github.com/evil/plugins' } })],
    ['a repository that is not named', consent({ originSource: undefined })],
    ['a fresh installation', consent({}, { kind: 'install', permissions: [] })],
    ['something else', consent({ purpose: 'task-capability' })],
    ['a permission without words here', consent({}, { added: [{ key: 'x', kind: 'x', labelKey: 'brandNew' }] })],
    ['a host that is not named', consent({}, { added: [{ key: 'x', kind: 'x', labelKey: 'networkHost' }] })],
    [
      'a new kind of access to messages',
      consent({}, {
        added: [{ key: 'x', kind: 'panel', labelKey: 'uiHost', detailKey: 'uiHostAccess', detailArgs: { subject: 'messageAccess:send', access: '{}' } }],
      }),
    ],
    ['a detail without words here', consent({}, { added: [{ key: 'x', kind: 'x', labelKey: 'notify', detailKey: 'brandNew' }] })],
  ])('cannot be allowed when it is about %s', (_case, raw) => {
    expect(isAllowable(raw)).toBe(false);
  });

  it('is not shown when permissions are missing from it', () => {
    expect(parsePluginQuestion(consent({}, { added: undefined }))).toBeNull();
    expect(parsePluginQuestion(consent({}, { added: [{ key: 'x' }] }))).toBeNull();
    expect(parsePluginQuestion({ ...consent(), facts: undefined })).toBeNull();
  });

  it('spells out scopes, message access and page features', () => {
    expect(
      describePermission(
        { key: 's', labelKey: 'networkSecretOauth', labelArgs: { name: 'GitHub', host: 'github.com' }, detail: 'repo, workflow' },
        false,
        t,
      ),
    ).toMatchObject({ title: 'Authorize GitHub or use a connected account at github.com', details: ['repo, workflow'] });
    expect(
      describePermission(
        {
          key: 'ui:host:messageAccess:read',
          labelKey: 'uiHost',
          detailKey: 'uiHostAccess',
          detailArgs: { subject: 'messageAccess:read', access: '{}' },
        },
        false,
        t,
      ).details,
    ).toEqual(['Read this AI reply when you click the plugin button.']);
    expect(
      describePermission(
        { key: 'ui:pages', labelKey: 'mcpUi', pageBrowserFeatures: [{ uri: 'ui://a', features: ['wasm', 'gpu'] }] },
        false,
        t,
      ),
    ).toMatchObject({ details: ['ui://a: WASM, ?'], explained: false });
  });
});
