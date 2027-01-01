import { readNaraColorScheme, type NaraColorScheme } from '../mcpApps/hostTheme';

export interface PluginSandboxTheme {
  theme: NaraColorScheme;
  dark: boolean;
  colors: Record<string, string>;
}

function isSafeCssValue(value: string): boolean {
  return value.length > 0 && value.length <= 160 && !/[<>{}@;\\]/.test(value);
}

function parseRgbChannels(color: string): [number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const digits = hex[1]!;
    if (digits.length === 3) {
      return [
        parseInt(digits[0]! + digits[0]!, 16),
        parseInt(digits[1]! + digits[1]!, 16),
        parseInt(digits[2]! + digits[2]!, 16),
      ];
    }
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgb\(\s*(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})\s*(?:,\s*|\s+)(\d{1,3})\s*\)$/i.exec(color);
  if (rgb) {
    const channels: [number, number, number] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (channels.every((c) => c >= 0 && c <= 255)) return channels;
  }
  return null;
}

function tintCssColor(color: string, alpha: number, fallback: string): string {
  const rgb = parseRgbChannels(color);
  if (rgb) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  }
  const mixed = `color-mix(in srgb, ${color} ${Math.round(alpha * 100)}%, transparent)`;
  return isSafeCssValue(mixed) ? mixed : fallback;
}

export function readPluginSandboxTheme(root?: HTMLElement | null): PluginSandboxTheme {
  const theme = readNaraColorScheme();
  const dark = theme === 'dark';
  const fallback = dark
    ? {
        bg: '#1f1f1f',
        surface: '#181818',
        elevated: '#1f1f1f',
        subtle: '#262626',
        border: 'rgba(255, 255, 255, 0.11)',
        borderStrong: 'rgba(255, 255, 255, 0.2)',
        fg: '#dcdcdc',
        fgSecondary: '#b8b8b8',
        fgMuted: '#a0a0a0',
        accent: '#6b9ff0',
        accentSoft: 'rgba(107, 159, 240, 0.16)',
        ctaBg: '#eeeeee',
        ctaFg: '#151515',
        green: '#46c176',
        red: '#f77f8b',
        errorBg: 'rgba(247, 127, 139, 0.14)',
        errorBorder: 'rgba(247, 127, 139, 0.35)',
        amber: '#f0ad3a',
      }
    : {
        bg: '#fffffc',
        surface: '#f9f9f6',
        elevated: '#fffffc',
        subtle: '#eaeae6',
        border: 'rgba(0, 0, 0, 0.1)',
        borderStrong: 'rgba(0, 0, 0, 0.19)',
        fg: '#1f1f1e',
        fgSecondary: '#454543',
        fgMuted: '#5c5c59',
        accent: '#417cdd',
        accentSoft: 'rgba(65, 124, 221, 0.1)',
        ctaBg: '#3c3f43',
        ctaFg: '#fcfcfc',
        green: '#146c34',
        red: '#b7182d',
        errorBg: 'rgba(183, 24, 45, 0.08)',
        errorBorder: 'rgba(183, 24, 45, 0.28)',
        amber: '#825500',
      };

  const read = (name: string, fb: string): string => {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fb;
    const val = getComputedStyle(root ?? document.documentElement).getPropertyValue(name).trim();
    return isSafeCssValue(val) ? val : fb;
  };

  const bg = read('--nara-background', fallback.bg);
  const surface = read('--nara-surface', fallback.surface);
  const elevated = read('--nara-elevated', fallback.elevated);
  const subtle = read('--nara-subtle', fallback.subtle);
  const hover = read('--nara-hover', subtle);
  const border = read('--nara-border', fallback.border);
  const borderStrong = read('--nara-border-strong', fallback.borderStrong);
  const fg = read('--nara-fg', fallback.fg);
  const fgSecondary = read('--nara-fg-secondary', fallback.fgSecondary);
  const fgMuted = read('--nara-fg-muted', fallback.fgMuted);
  const accent = read('--nara-accent', fallback.accent);
  const accentText = read('--nara-accent-text', accent);
  const accentSoft = tintCssColor(accent, dark ? 0.16 : 0.1, fallback.accentSoft);
  const green = read('--nara-green', fallback.green);
  const red = read('--nara-red', fallback.red);
  const errorBg = tintCssColor(red, dark ? 0.14 : 0.08, fallback.errorBg);
  const errorBorder = tintCssColor(red, dark ? 0.35 : 0.28, fallback.errorBorder);
  const amber = read('--nara-amber', fallback.amber);
  const ctaBg = read('--nara-cta-bg', fallback.ctaBg);
  const ctaFg = read('--nara-cta-fg', fallback.ctaFg);

  const colors: Record<string, string> = {
    'panel-bg': bg,
    surface,
    'surface-elevated': elevated,
    'surface-chip': subtle,
    'surface-hover': hover,
    'settings-theme-card-bg': surface,
    'border-default': border,
    border,
    'border-strong': borderStrong,
    'text-primary': fg,
    'text-secondary': fgSecondary,
    'text-secondary-mid': fgSecondary,
    'text-tertiary': fgMuted,
    'text-placeholder': fgMuted,
    text: fg,
    muted: fgMuted,
    bg,
    accent: accentText,
    'accent-soft': accentSoft,
    'accent-cta-bg': ctaBg,
    'accent-pure-cta-fg': ctaFg,
    'status-success': green,
    'status-warning': amber,
    'status-bar-accent': accentText,
    'error-fg': red,
    'error-bg': errorBg,
    'error-border': errorBorder,
    'focus-ring': accentText,
    'focus-ring-soft': accentSoft,
    'msg-tool-card-bg': elevated,
    'msg-tool-card-border': border,
    'msg-tool-card-text': fg,
    'msg-tool-card-chevron': fgMuted,
  };

  return { theme, dark, colors };
}
