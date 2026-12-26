export type DemoScenario = 'default' | 'empty' | 'offline' | 'login' | 'legacy';

export function parseDemoScenario(search: string): DemoScenario | null {
  const raw = new URLSearchParams(search).get('demo')?.trim().toLowerCase();
  if (!raw || raw === '0' || raw === 'false' || raw === 'off') return null;
  if (raw === 'empty' || raw === 'offline' || raw === 'login' || raw === 'legacy') return raw;
  return 'default';
}
