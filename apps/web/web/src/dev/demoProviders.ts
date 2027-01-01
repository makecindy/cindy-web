const cindyModel = (id: string, name: string, description: string) => ({
  id,
  name,
  description,
  group: 'deepseek',
  efforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
  contextWindow: 200_000,
});

const CINDY_PROVIDER = {
  id: 'xd',
  name: 'Cindy',
  connected: true,
  access: { kind: 'managed' },
  remoteInvocationEnabled: true,
  agents: ['claude-code'],
  routing: { 'claude-code': { wireProtocol: 'anthropic-messages' } },
  models: {
    'claude-code': [
      cindyModel('deepseek/deepseek-v4', 'DeepSeek V4', 'Everyday coding at a low price'),
      cindyModel('deepseek/deepseek-v4-lite', 'DeepSeek V4 Lite', 'Quick edits and questions'),
      cindyModel('deepseek/deepseek-v5-preview', 'DeepSeek V5 Preview', 'A model without a price yet'),
    ],
  },
};

/** Answers `maker:usage:model-pricing`, which knows only the models of Cindy itself. */
export const DEMO_MODEL_PRICES = {
  'deepseek/deepseek-v4': { inputUsdPerMtok: 0.56, outputUsdPerMtok: 1.68, costDiscount: 0.2 },
  'deepseek/deepseek-v4-lite': { inputUsdPerMtok: 0.0075, outputUsdPerMtok: 0.3 },
};

export function buildDemoProviders(deviceId: string): unknown[] {
  const providers: unknown[] = [
    {
      id: 'anthropic',
      name: 'Claude',
      connected: deviceId !== 'runner-linux',
      subscriptionAccountKeys: ['anthropic:demo-account'],
      ...(deviceId === 'runner-linux'
        ? { subscriptionAccount: { source: 'oauth', reconnectRequired: true } }
        : {}),
      remoteInvocationEnabled: true,
      agents: ['claude-code', 'codex', 'pi'],
      routing: {
        'claude-code': { wireProtocol: 'anthropic-messages' },
        codex: { wireProtocol: 'anthropic-messages' },
        pi: {},
      },
      models: {
        'claude-code': [
          {
            id: 'claude-opus-5-6',
            name: 'Opus 5.6',
            description: 'Feature work, best at front-end',
            group: 'anthropic',
            efforts: ['low', 'medium', 'high', 'max'],
            defaultEffort: 'medium',
            supportsFastMode: true,
            contextWindow: 200_000,
          },
          {
            id: 'claude-sonnet-4-5',
            name: 'Sonnet 4.5',
            description: 'Fast everyday coding and reviews',
            group: 'anthropic',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            supportsFastMode: true,
            contextWindow: 200_000,
          },
        ],
        codex: [
          {
            id: 'claude-opus-5-6',
            name: 'Opus 5.6',
            description: 'Feature work, best at front-end',
            group: 'anthropic',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            supportsFastMode: false,
            contextWindow: 200_000,
          },
        ],
        pi: [
          {
            id: 'claude-opus-5-6',
            name: 'Opus 5.6',
            group: 'anthropic',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            supportsFastMode: false,
            contextWindow: 200_000,
          },
        ],
      },
    },
    {
      id: 'openai',
      name: 'OpenAI',
      connected: true,
      remoteInvocationEnabled: true,
      subscriptionAccountKeys: ['openai:demo-account'],
      agents: ['codex', 'claude-code', 'pi'],
      routing: {
        codex: { wireProtocol: 'openai-responses' },
        'claude-code': { wireProtocol: 'openai-responses' },
        pi: {},
      },
      models: {
        codex: [
          {
            id: 'gpt-6.2-astra',
            name: 'GPT-6.2 Astra',
            description: 'Cross-service bugs, open problems',
            group: 'gpt',
            efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
            defaultEffort: 'high',
            supportsFastMode: true,
            supportsUltrafastMode: true,
            contextWindow: 272_000,
          },
          {
            id: 'gpt-6.2-sol',
            name: 'GPT-6.2 Sol',
            description: 'Bug fixes and feature work',
            group: 'gpt',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            supportsFastMode: true,
            contextWindow: 272_000,
          },
        ],
        'claude-code': [
          {
            id: 'chatgpt/gpt-6.2-astra',
            name: 'GPT-6.2 Astra',
            group: 'gpt',
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'high',
            supportsFastMode: false,
            contextWindow: 272_000,
          },
        ],
      },
    },
  ];
  if (deviceId !== 'runner-studio') return providers;
  const claude = providers[0] as Record<string, unknown>;
  return [
    ...providers,
    { ...claude, id: 'anthropic-work', name: 'Claude (work login)' },
    CINDY_PROVIDER,
  ];
}
