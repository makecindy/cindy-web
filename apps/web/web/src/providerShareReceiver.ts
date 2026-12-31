import { buildProviderShareLink, parseProviderShareLink } from '@cindy/device-link';
import { isAnswerLost } from './net/uncertainDelivery';
import {
  shareFailure,
  type ShareFailure,
  type ShareOffer,
  type ShareReceiveReply,
  type ShareReceiveRequest,
} from './providerShare';

export interface ShareComputer {
  deviceId: string;
  name: string;
}

export type ShareReceiveOutcome = 'joined' | 'declined' | 'invalid' | 'self' | 'uncertain' | ShareFailure;

export type ShareReceiveView =
  | { kind: 'idle' | 'choose' }
  | { kind: 'reading'; computer: ShareComputer }
  | { kind: 'offer'; computer: ShareComputer; offer: ShareOffer; problem?: 'offline' | 'notAccepted' }
  | { kind: 'accepting'; computer: ShareComputer; offer: ShareOffer }
  /** Accepted, and the owner has to approve it. */
  | { kind: 'pending'; computer: ShareComputer; code: string; requestId: string; deadlineMs: number }
  /** Accepted, but nobody knows whether that arrived. */
  | { kind: 'checking'; computer: ShareComputer }
  | { kind: 'done'; computer: ShareComputer; outcome: ShareReceiveOutcome };

const IDLE: ShareReceiveView = { kind: 'idle' };
const FOLLOW_MS = 5_000;
const RETRY_MS = 15_000;
const APPROVAL_GRACE_MS = 60_000;
const MAX_CHECK_FAILURES = 8;

/** Only the link itself, without the text it was pasted with. */
export function readShareLink(text: string): string | null {
  const found = parseProviderShareLink(text);
  return found && buildProviderShareLink(found.invitation, found.server);
}

/**
 * Takes one share link from pasting to its end. The link is a secret: it lives here, in memory, until
 * then. An accepted share is followed on, also after the panel was closed and opened again; only
 * `accept` accepts, so a lost answer is looked up and never sent again.
 */
export class ShareReceiver {
  private view: ShareReceiveView = IDLE;
  private link: string | null = null;
  private step = 0;
  private active = false;
  private left = false;
  /** The step whose lookup is on its way; a later step does not wait for it. */
  private looking: number | null = null;
  private checkFailures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly send: (deviceId: string, request: ShareReceiveRequest) => Promise<ShareReceiveReply>,
    private readonly onJoined: (deviceId: string) => void,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getView = (): ShareReceiveView => this.view;

  start(text: string): boolean {
    this.link = readShareLink(text);
    if (this.link) this.show({ kind: 'choose' });
    return this.link !== null;
  }

  chooseAgain(): void {
    if (this.link) this.show({ kind: 'choose' });
  }

  async read(computer: ShareComputer): Promise<void> {
    const { link } = this;
    if (!link || this.view.kind !== 'choose') return;
    const step = this.show({ kind: 'reading', computer });
    let next: ShareReceiveView;
    try {
      const reply = await this.send(computer.deviceId, { operation: 'preview', link });
      next =
        reply.status === 'offer'
          ? { kind: 'offer', computer, offer: reply.offer }
          : { kind: 'done', computer, outcome: outcomeOf(reply) ?? 'failed' };
    } catch (error) {
      next = { kind: 'done', computer, outcome: shareFailure(error) };
    }
    if (step === this.step) this.show(next);
  }

  async accept(): Promise<void> {
    const { link, view } = this;
    if (!link || view.kind !== 'offer') return;
    const { computer, offer } = view;
    const step = this.show({ kind: 'accepting', computer, offer });
    let next: ShareReceiveView;
    try {
      const reply = await this.send(computer.deviceId, { operation: 'accept', link });
      const outcome = outcomeOf(reply);
      next =
        reply.status === 'pending'
          ? {
              kind: 'pending',
              computer,
              code: reply.code,
              requestId: reply.requestId,
              deadlineMs: reply.expiresAtMs + APPROVAL_GRACE_MS,
            }
          : outcome
            ? { kind: 'done', computer, outcome }
            : { kind: 'checking', computer };
    } catch (error) {
      const failure = shareFailure(error);
      next =
        failure === 'update'
          ? { kind: 'done', computer, outcome: failure }
          : failure === 'offline' && !isAnswerLost(error)
            ? { kind: 'offer', computer, offer, problem: 'offline' }
            : // The computer can fail after the share service has already taken the request.
              { kind: 'checking', computer };
    }
    if (step === this.step) this.show(next);
  }

  close(): void {
    this.show(IDLE);
  }

  /** What was not accepted yet does not outlive the panel. */
  leave(): void {
    this.setActive(false);
    this.left = true;
    if (!['accepting', 'pending', 'checking'].includes(this.view.kind)) this.close();
  }

  setActive(active: boolean): void {
    this.active = active;
    this.left = false;
    this.follow(0);
  }

  private show(next: ShareReceiveView): number {
    // Neither was accepted, so the link must not stay behind a closed panel.
    const isOpen = next.kind === 'offer' || (next.kind === 'done' && canChooseAgain(next.outcome));
    const view = this.left && isOpen ? IDLE : next;
    this.view = view;
    this.step += 1;
    this.checkFailures = 0;
    if (view.kind === 'idle') this.link = null;
    if (view.kind === 'done') {
      if (!canChooseAgain(view.outcome)) this.link = null;
      if (view.outcome === 'joined') this.onJoined(view.computer.deviceId);
    }
    this.follow(view.kind === 'pending' ? FOLLOW_MS : 0);
    for (const listener of [...this.listeners]) listener();
    return this.step;
  }

  private follow(delayMs: number): void {
    clearTimeout(this.timer);
    if (!this.active || this.looking === this.step) return;
    if (this.view.kind !== 'pending' && this.view.kind !== 'checking') return;
    this.timer = setTimeout(() => void this.look(), delayMs);
  }

  private async look(): Promise<void> {
    const { view, link, step } = this;
    if (!link || (view.kind !== 'pending' && view.kind !== 'checking')) return;
    const { computer } = view;
    const overdue = view.kind === 'pending' && Date.now() >= view.deadlineMs;
    this.looking = step;
    let next: ShareReceiveView | null = null;
    let delayMs = FOLLOW_MS;
    try {
      const reply = await this.send(
        computer.deviceId,
        view.kind === 'pending' ? { operation: 'status', requestId: view.requestId } : { operation: 'preview', link },
      );
      const outcome = outcomeOf(reply);
      if (view.kind === 'pending') {
        // The computer forgets its requests when it restarts, but not the shares it has.
        if (overdue || (reply.status !== 'waiting' && reply.status !== 'pending')) {
          next = outcome ? { kind: 'done', computer, outcome } : { kind: 'checking', computer };
        }
      } else if (reply.status === 'offer') {
        next = { kind: 'offer', computer, offer: reply.offer, problem: 'notAccepted' };
      } else {
        // The link is used up now, which may have been this very request.
        next = { kind: 'done', computer, outcome: outcome === 'joined' ? outcome : 'uncertain' };
      }
    } catch (error) {
      delayMs = RETRY_MS;
      if (view.kind === 'checking') {
        if (step === this.step) this.checkFailures += 1;
        if (shareFailure(error) === 'update' || this.checkFailures >= MAX_CHECK_FAILURES) {
          next = { kind: 'done', computer, outcome: 'uncertain' };
        }
      } else if (overdue) {
        next = { kind: 'checking', computer };
      }
    }
    if (step !== this.step) return;
    this.looking = null;
    if (next) this.show(next);
    else this.follow(delayMs);
  }
}

function outcomeOf({ status }: ShareReceiveReply): 'joined' | 'declined' | 'invalid' | 'self' | null {
  return status === 'joined' || status === 'declined' || status === 'invalid' || status === 'self' ? status : null;
}

export function canChooseAgain(outcome: ShareReceiveOutcome): boolean {
  return outcome === 'update' || outcome === 'offline' || outcome === 'failed';
}
