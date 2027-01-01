// @vitest-environment jsdom
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';
import { renewScreen } from './renewScreen';

const terminals: Terminal[] = [];
const setup = async (output: string) => {
  const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  terminals.push(terminal);
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  await write(output);
  await renewScreen(terminal, 'Closed');
  await write('$ ');
  const { active } = terminal.buffer;
  const lines = Array.from({ length: active.length }, (_, row) => active.getLine(row)!.translateToString(true));
  while (lines.at(-1) === '') lines.pop();
  return { terminal, lines };
};

describe('renewScreen', () => {
  afterEach(() => terminals.splice(0).forEach((terminal) => terminal.dispose()));

  it('puts the new shell below the output, including what left the screen', async () => {
    const { lines } = await setup('1\r\n2\r\n3\r\n4\r\n5\r\n6');
    expect(lines).toEqual(['1', '2', '3', '4', '5', '6', 'Closed', '$ ']);
  });

  it('leaves no gap on an empty screen', async () => {
    expect((await setup('')).lines).toEqual(['Closed', '$ ']);
  });

  it('keeps what stands below the cursor', async () => {
    expect((await setup('a\r\nb\r\nc\x1b[1;1H')).lines).toEqual(['a', 'b', 'c', 'Closed', '$ ']);
  });

  it('leaves a full-screen program and the modes it set', async () => {
    const { terminal, lines } = await setup(
      'vim\r\n\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?1h\x1b[?25l\x1b[2;3r\x1b[31mfile',
    );
    expect(lines).toEqual(['vim', 'Closed', '$ ']);
    expect(terminal.buffer.active.type).toBe('normal');
    expect(terminal.modes).toMatchObject({
      applicationCursorKeysMode: false,
      bracketedPasteMode: false,
      mouseTrackingMode: 'none',
      sendFocusMode: false,
    });
    const { active } = terminal.buffer;
    expect(active.getLine(active.baseY + active.cursorY)!.getCell(0)!.isFgDefault()).toBe(true);
  });

  it('ends a control string the old shell did not finish', async () => {
    expect((await setup('a\x1b]0;title')).lines).toEqual(['a', 'Closed', '$ ']);
  });
});
