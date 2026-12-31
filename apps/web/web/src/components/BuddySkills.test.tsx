// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteActionInvokeRequest, RemoteResourceGetRequest } from '@cindy/device-link';

const { remoteResourceGet, remoteResourceInvoke } = vi.hoisted(() => ({
  remoteResourceGet: vi.fn(),
  remoteResourceInvoke: vi.fn(),
}));
vi.mock('../api', () => ({ api: { remoteResourceGet, remoteResourceInvoke } }));

import { I18nProvider } from '../i18n';
import { BuddySkills } from './BuddySkills';

interface HostSkill {
  slug: string;
  name: string;
  description: string;
  body: string;
  updatedAt: string;
  enabled?: boolean;
}

const RECAP: HostSkill = {
  slug: 'daily-recap',
  name: 'Daily recap',
  description: 'When asked for a recap',
  body: 'Lead with blockers.',
  updatedAt: 'v1',
};

/** Answers like the computer does, so each test only says what goes wrong. */
class FakeHost {
  skills: HostSkill[] = [{ ...RECAP }];
  calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  /** Runs before an operation; throw to fail it, or call `apply` first to lose only the answer. */
  before: Partial<Record<string, (apply: () => unknown) => void>> = {};

  /** A skill's page, with a removal that is only good for the version on it. */
  page = async (_deviceId: string, request: RemoteResourceGetRequest) => {
    const skill = this.skills.find((entry) => request.ref.id === `settings:bot-1/skills/${entry.slug}`);
    if (!skill) throw new Error('[IPC_ERROR] [NOT_FOUND] Skill unavailable');
    const actionId = `${skill.slug}@${skill.updatedAt}`;
    return {
      ref: request.ref,
      revision: skill.updatedAt,
      display: { title: skill.name },
      links: [],
      blocks: skill.body.length > 55_000 ? [] : [{ id: 'remove', primitive: 'action', fallbackMarkdown: '', data: { actionId } }],
      actions: [{ id: actionId, label: 'Delete' }],
    };
  };

  handle = async (_deviceId: string, request: RemoteActionInvokeRequest) => {
    if (request.actionId !== 'management:settings') {
      this.calls.push({ op: 'remove', args: {} });
      this.before.remove?.(() => undefined);
      const skill = this.skills.find((entry) => request.actionId === `${entry.slug}@${entry.updatedAt}`);
      if (!skill) throw new Error('[IPC_ERROR] [PRECONDITION_FAILED] Resource changed; refresh before retrying');
      this.skills = this.skills.filter((entry) => entry !== skill);
      return { effects: [] };
    }
    const { op, args } = request.input as { op: string; args: Record<string, unknown> };
    this.calls.push({ op, args });
    this.before[op]?.(() => this.run(op, args));
    return { effects: [], result: this.run(op, args) };
  };

  private run(op: string, args: Record<string, unknown>) {
    const skill = this.skills.find((entry) => entry.slug === args.slug);
    if (op === 'capabilities.catalog') {
      return { ok: true, value: { personal: this.skills.map(({ body: _body, ...rest }) => rest) } };
    }
    if (op === 'skills.read') return { ok: true, value: skill ? { ...skill } : null };
    if (!skill) return { ok: false, code: 'NOT_FOUND', message: 'Skill does not exist' };
    if (op === 'skills.setEnabled') skill.enabled = args.enabled as boolean;
    if (op === 'skills.save') {
      if (args.expectedUpdatedAt !== skill.updatedAt) {
        return {
          ok: false,
          code: 'PRECONDITION_FAILED',
          message: 'Skill could not be saved; refresh before retrying',
        };
      }
      Object.assign(skill, { name: args.name, description: args.description, body: args.body });
      skill.updatedAt = `${skill.updatedAt}+`;
    }
    return { ok: true, value: null };
  }

  count(op: string) {
    return this.calls.filter((call) => call.op === op).length;
  }
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('BuddySkills', () => {
  let container: HTMLDivElement;
  let root: Root;
  let host: FakeHost;
  const onDirtyChange = vi.fn();
  const onToast = vi.fn();
  let work = 0;
  const trackWork = (delta: number) => (work += delta);
  const describeError = (code: string) => `error:${code}`;

  const render = async (props: Partial<{ active: boolean; online: boolean }> = {}) => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <BuddySkills
            executorId="dev-1"
            botId="bot-1"
            active
            online
            describeError={describeError}
            onDirtyChange={onDirtyChange}
            trackWork={trackWork}
            onToast={onToast}
            {...props}
          />
        </I18nProvider>,
      );
    });
  };
  const click = async (el: Element | null | undefined) => {
    await act(async () => (el as HTMLElement).click());
  };
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === text)!;
  const toggle = () => container.querySelector('[role="switch"]');
  const alert = () => container.querySelector('[role="alert"] span')?.textContent ?? null;
  const field = (index: number) =>
    container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')[index]!;
  const type = async (index: number, value: string) => {
    await act(async () => setValue(field(index), value));
  };
  const openSkill = () => click(container.querySelector('.nara-buddy-memory-row'));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.clearAllMocks();
    host = new FakeHost();
    remoteResourceGet.mockImplementation(host.page);
    remoteResourceInvoke.mockImplementation(host.handle);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('reads nothing until the tab is shown, and again when the computer comes back', async () => {
    await render({ active: false });
    expect(host.calls).toEqual([]);
    await render();
    expect(host.count('capabilities.catalog')).toBe(1);
    await render({ online: false });
    expect(toggle()).toHaveProperty('disabled', true);
    host.skills[0]!.enabled = false;
    await render();
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('turns a skill off, and reports the request while it is on its way', async () => {
    await render();
    let release!: () => void;
    remoteResourceInvoke.mockImplementationOnce(async (deviceId: string, request: RemoteActionInvokeRequest) => {
      await new Promise<void>((resolve) => (release = resolve));
      return host.handle(deviceId, request);
    });
    await click(toggle());
    expect(work).toBe(1);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await act(async () => release());
    expect(work).toBe(0);
    expect(host.skills[0]!.enabled).toBe(false);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
  });

  it('ends with the computer’s list when a switch overtakes a list read', async () => {
    await render();
    let release!: () => void;
    const handle = host.handle;
    remoteResourceInvoke.mockImplementationOnce(async (deviceId: string, request: RemoteActionInvokeRequest) => {
      const answer = await handle(deviceId, request);
      await new Promise<void>((resolve) => (release = resolve));
      return answer;
    });
    await render({ active: false });
    await render();
    host.skills.push({ ...RECAP, slug: 'new', name: 'New one' });
    await click(toggle());
    await act(async () => release());
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(container.textContent).toContain('New one');
  });

  it('shows the real state when the answer to a switch is lost', async () => {
    await render();
    host.before['skills.setEnabled'] = (apply) => {
      apply();
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    };
    await click(toggle());
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(alert()).toBeNull();
    expect(host.count('skills.setEnabled')).toBe(1);

    host.before['skills.setEnabled'] = () => {
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    };
    await click(toggle());
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(alert()).toBe('error:TIMEOUT');
  });

  it('still reports a failed switch when the tab is reopened during the check', async () => {
    await render();
    let release!: () => void;
    host.before['skills.setEnabled'] = () => {
      remoteResourceInvoke.mockImplementationOnce(async (deviceId: string, request: RemoteActionInvokeRequest) => {
        await new Promise<void>((resolve) => (release = resolve));
        return host.handle(deviceId, request);
      });
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    };
    await click(toggle());
    await render({ active: false });
    await render();
    await act(async () => release());
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(alert()).toBe('error:TIMEOUT');
  });

  it('shows no switches when the state after a failure cannot be read', async () => {
    await render();
    host.before['skills.setEnabled'] = () => {
      throw new Error('[IPC_ERROR] [OFFLINE] gone');
    };
    host.before['capabilities.catalog'] = host.before['skills.setEnabled'];
    await click(toggle());
    expect(toggle()).toBeNull();
    expect(alert()).toBe('error:OFFLINE');
    host.before = {};
    await click(button('Try again'));
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    expect(alert()).toBeNull();
  });

  it('saves an edit against the version that was read', async () => {
    await render();
    await openSkill();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await type(2, '    Lead with blockers. Keep it short.');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await click(button('Save changes'));
    expect(host.calls.find((call) => call.op === 'skills.save')!.args).toEqual({
      slug: 'daily-recap',
      name: 'Daily recap',
      description: 'When asked for a recap',
      body: '    Lead with blockers. Keep it short.',
      expectedUpdatedAt: 'v1',
    });
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(toggle()).not.toBeNull();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('never overwrites a newer version: keeps the edit, takes the other changes, and asks again', async () => {
    await render();
    await openSkill();
    await type(1, 'When asked for a recap ');
    await type(2, 'My version');
    Object.assign(host.skills[0]!, { description: 'Newer description', body: 'Newer body', updatedAt: 'v2' });
    await click(button('Save changes'));
    expect(host.skills[0]!.body).toBe('Newer body');
    expect(alert()).toContain('Updated with newer changes');
    expect(host.count('capabilities.catalog')).toBe(2);
    expect(field(1).value).toBe('Newer description');
    expect(field(2).value).toBe('My version');
    await render({ active: false });
    await render();
    expect(alert()).toContain('Updated with newer changes');
    await click(button('Save changes'));
    expect(host.skills[0]).toMatchObject({ description: 'Newer description', body: 'My version' });
  });

  it('recognizes a save whose answer was lost, and keeps the edit when nothing was saved', async () => {
    await render();
    await openSkill();
    await type(2, '    Lead with blockers.');
    host.before['skills.save'] = () => {
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    };
    await click(button('Save changes'));
    expect(alert()).toBe('error:TIMEOUT');
    expect(field(2).value).toBe('    Lead with blockers.');

    host.before['skills.save'] = (apply) => {
      apply();
      throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
    };
    await click(button('Save changes'));
    expect(alert()).toBeNull();
    expect(toggle()).not.toBeNull();
    expect(host.count('skills.save')).toBe(2);
  });

  it('deletes only after a confirmation, and not a version the user has not seen', async () => {
    await render();
    await openSkill();
    await click(button('Delete'));
    expect(host.calls.at(-1)!.op).toBe('skills.read');
    Object.assign(host.skills[0]!, { body: 'Newer body', updatedAt: 'v2' });
    await click(button('Delete permanently'));
    expect(host.count('remove')).toBe(0);
    expect(field(2).value).toBe('Newer body');
    // The skill changes between the check and the deletion: show it, not the edit in its place.
    await type(2, 'My version');
    host.before.remove = () => Object.assign(host.skills[0]!, { body: 'Newest body', updatedAt: 'v3' });
    await click(button('Delete'));
    await click(button('Delete permanently'));
    expect(field(2).value).toBe('Newest body');
    host.before = {};
    await click(button('Delete'));
    await click(button('Delete permanently'));
    expect(host.skills).toEqual([]);
    expect(container.textContent).toContain('No personal skills yet');
  });

  it('keeps a skill the computer cannot safely delete', async () => {
    host.skills[0]!.body = 'x'.repeat(56_000);
    await render();
    await openSkill();
    await click(button('Delete'));
    await click(button('Delete permanently'));
    expect(host.skills).toHaveLength(1);
    expect(alert()).toBe('error:PRECONDITION_FAILED');
  });

  it('says so when the skill is gone, and does not offer to save what the computer would refuse', async () => {
    await render();
    host.skills = [];
    await openSkill();
    expect(alert()).toBe('This skill no longer exists.');

    host.skills = [{ ...RECAP }];
    await render({ active: false });
    await render();
    await openSkill();
    await type(2, 'x'.repeat(57 * 1024));
    expect(button('Save changes').disabled).toBe(true);
    expect(alert()).toBe('Content is too large to save');
  });
});
