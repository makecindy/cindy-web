import { describe, expect, it } from 'vitest';
import { cloneProgressText, readableGitError, withoutCredentials } from './projectImports';

describe('withoutCredentials', () => {
  it.each([
    ['https://user:s3cret@host.example/team/app.git', 'https://host.example/team/app.git'],
    ['https://ghp_s3cret@github.com/owner/app', 'https://github.com/owner/app'],
    ['user:s3cret@github.com/owner/app', 'github.com/owner/app'],
    ['s3cret@github.com/owner/app', 'github.com/owner/app'],
    ['ssh://git:s3cret@host.example:2222/team/app', 'ssh://git@host.example:2222/team/app'],
    ['ssh://bob@mail.example:s3cret@host.example/team/app', 'ssh://bob@host.example/team/app'],
    ['https://host.example/team/app.git?private_token=s3cret', 'https://host.example/team/app.git'],
    ['host.example/team/app?private_token=s3cret', 'host.example/team/app'],
  ])('takes the secret out of %s', (address, clean) => {
    expect(withoutCredentials(address)).toBe(clean);
  });

  it.each([
    'git@github.com:owner/app.git',
    'ssh://git@host.example:2222/team/app',
    'https://host.example/@scope/app',
    'https://github.com/owner/app?tab=readme',
    'owner/app',
    'my project',
  ])('leaves %s alone', (address) => {
    expect(withoutCredentials(address)).toBe(address);
  });
});

it.each([
  'https://bob:s3cret@host.example/app.git/',
  'https://bob@mail.example:s3cret@host.example/app.git/',
  'https://host.example/app.git/?private_token=s3cret',
])(
  'shows what git said about %s without its sign-in part',
  (address) => {
    expect(readableGitError(`fatal: unable to access '${address}': 403`)).toBe(
      "fatal: unable to access 'https://host.example/app.git/': 403",
    );
  },
);

it('words progress from whatever part of it the device knows', () => {
  const t = (key: string) => key.split('.').at(-1)!;
  expect(cloneProgressText(undefined, t)).toBe('connecting');
  expect(cloneProgressText({ phase: 'receiving', percent: 0, bytesText: '1 MiB', rateText: '2 MiB/s' }, t)).toBe(
    'receiving 0% · 1 MiB · 2 MiB/s',
  );
  expect(cloneProgressText({ phase: 'resolving', done: 0 }, t)).toBe('resolving');
});
