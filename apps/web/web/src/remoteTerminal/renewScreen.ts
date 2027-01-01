import type { Terminal } from '@xterm/xterm';

const LEAVE_PROGRAM = '\x18\x1b\\\x1b7\x1b[?1049l';
const DEFAULT_MODES =
  '\x1b[!p\x1b]8;;\x1b\\\x1b[0 q\x1b[4l\x1b[?1l\x1b>\x1b[?7h\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?1016l\x1b[?2004l';

const written = (terminal: Terminal, data: string) =>
  new Promise<void>((resolve) => terminal.write(data, resolve));

export async function renewScreen(terminal: Terminal, note: string): Promise<void> {
  await written(terminal, LEAVE_PROGRAM);
  const { active } = terminal.buffer;
  let row = terminal.rows - 1;
  while (row >= 0 && !active.getLine(active.baseY + row)?.translateToString(true)) row -= 1;
  const place = row < 0 ? '\x1b[H' : `\x1b[${row + 1};1H\r\n`;
  await written(terminal, `${DEFAULT_MODES}${place}\x1b[2m${note}\x1b[0m\r\n`);
}
