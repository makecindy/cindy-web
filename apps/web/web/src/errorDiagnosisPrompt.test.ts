import { describe, expect, it } from 'vitest';
import { buildErrorDiagnosisPrompt } from './errorDiagnosisPrompt';
import { translate } from './i18n/core';

const KEY = 'sk-ant-api03-SECRETSECRET1234';
const TOKEN = 'eyJhbGciOi.SECRETPAYLOAD.sig';

describe('buildErrorDiagnosisPrompt', () => {
  it('removes credentials from every part of the error before it reaches the draft', () => {
    const prompt = buildErrorDiagnosisPrompt((key, params) => translate('en', key, params), 'dev-1', 's-1', {
      message: `Request refused for key ${KEY}`,
      details: `401 POST https://example.test/v1?api_key=${KEY}\nAuthorization: Bearer ${TOKEN}\n{"password":"hunter2"}`,
      reason: `token=${TOKEN}`,
    });

    expect(prompt).not.toMatch(/SECRET|hunter2/);
    expect(prompt).toContain('cindy://session/s-1?device=dev-1');
    expect(prompt).toContain('Request refused for key');
    expect(prompt).toContain('401 POST https://example.test/v1');
    expect(prompt).toMatch(/reason: token=/);
  });
});
