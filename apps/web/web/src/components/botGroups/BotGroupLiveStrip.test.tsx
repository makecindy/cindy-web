// @vitest-environment jsdom
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { I18nProvider } from '../../i18n';
import { BotGroupLiveStrip } from './BotGroupLiveStrip';

const strip = (stopping: boolean[], busyAction: string | null = null) => {
  const group = {
    members: stopping.map((_, index) => ({ botId: `b${index}`, name: `Bot ${index}` })),
    round: {
      status: 'running',
      canStop: true,
      speakers: stopping.map((value, index) => ({ botId: `b${index}`, ...(value ? { stopping: true } : {}) })),
    },
  } as unknown as BotGroupRemoteChatData;
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <BotGroupLiveStrip group={group} executorId="d" hostOnline busyAction={busyAction} onStop={() => undefined} />
    </I18nProvider>,
  );
};

it('keeps saying Stopping until every reply has stopped', () => {
  expect(strip([false, false])).not.toContain('Stopping');
  expect(strip([false, false], 'stop')).toContain('Stopping');
  expect(strip([true, true])).toContain('Stopping');
  expect(strip([true, false])).not.toContain('Stopping');
});
