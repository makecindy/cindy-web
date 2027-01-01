import type { RawMessage } from '../types';
import { demoSendToSessionRows } from './demoSeed';

const letter = (id: string, content: string, createdAt: number, silenced = true): RawMessage => ({
  id,
  clientId: id,
  role: 'user',
  content,
  createdAt,
  agentMeta: {
    origin: { kind: 'session', senderSessionId: 'sess-approval', senderSessionTitle: '外包账单核对' },
    ...(silenced ? { turnSilenced: true } : {}),
  },
});

const reply = (id: string, content: string, createdAt: number): RawMessage => ({
  id,
  clientId: id,
  role: 'assistant',
  content,
  createdAt,
  agentMeta: { turnCompleted: true },
});

export function demoSilentTurns(startAt: number): RawMessage[] {
  const at = (minutes: number) => startAt + minutes * 60_000;
  return [
    letter('m-cl-s1', '已向对方发出工时差异说明，等待回复。', at(0)),
    reply('m-cl-s1-r', '已记录，等对方回复。', at(0.5)),
    letter('m-cl-s2', '对方确认多出的 3 小时是返工，同意按 40 小时结算。', at(10)),
    ...demoSendToSessionRows(at(10.1), [
      { id: 'cl-send-approval', target: 'sess-approval', title: '外包账单核对', wake: 'resumed' },
    ]),
    reply('m-cl-s2-r', '**已转给核对任务**，按 40 小时更新账单。', at(10.5)),
    letter('m-cl-s3', '付款平台拒绝了更新：账期已锁定。', at(20), false),
    reply('m-cl-s3-r', '付款平台锁了账期，我这边改不了。要等到下月 1 日，还是请财务解锁？', at(20.5)),
  ];
}
