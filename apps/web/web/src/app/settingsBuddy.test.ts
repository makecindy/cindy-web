import { expect, it, vi } from 'vitest';
import { findBuddyMove, settleBuddyMove, startBuddyMove } from '../net/buddyHome';
import type { BuddyProfile } from '../types';
import { resolveSettingsBuddy } from './settingsBuddy';

const cindyOn = (executorId: string) =>
  ({
    id: 'buddy:cindy',
    botId: 'cindy-default',
    executorId,
    executorOnline: true,
    memberKeys: [{ executorId, botId: 'cindy-default' }],
  }) as unknown as BuddyProfile;

it('follows a moving Cindy from the address of the computer it left', async () => {
  const address = 'home::cindy-default';
  expect(resolveSettingsBuddy(address, [cindyOn('home')])?.executorId).toBe('home');
  expect(resolveSettingsBuddy(address, [cindyOn('next')])).toBeNull();

  await startBuddyMove(
    {
      homeDeviceId: 'home',
      botId: 'cindy-default',
      name: 'Cindy',
      target: { deviceId: 'next', name: 'Laptop' },
      alreadyOnTarget: false,
      builtin: true,
    },
    undefined,
    {
      readBuddyHomeVersion: vi.fn(),
      listBuddyHomeTargets: vi.fn(),
      handOverBuddy: vi.fn(async () => ({ ok: true as const })),
    },
  );
  expect(resolveSettingsBuddy(address, [cindyOn('next')])?.executorId).toBe('next');
  settleBuddyMove(findBuddyMove('home', 'cindy-default')!, true);
});
