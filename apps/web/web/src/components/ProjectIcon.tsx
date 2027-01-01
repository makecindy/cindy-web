import { createElement, useEffect, useId, useState } from 'react';
import {
  defaultProjectColor,
  defaultProjectLetters,
  isProjectIconGradient,
  isProjectImageDraft,
  parseProjectLetters,
  parseProjectSymbol,
  projectIconGradientStopCount,
  type ProjectIconColor,
} from '@cindy/maker-shared/project-alias-sync';
import { projectSymbolDrawing, projectSymbolPaintNode } from '@cindy/maker-shared/project-symbol-icons';
import { loadProjectImage, useAutomaticProjectIcon } from '../projectImages';
import type { ProjectSummary } from '../projects';

function useProjectImage(icon: string | null, deviceId: string, dir: string): string | null {
  const wanted = icon?.startsWith('cindy-media://') ? icon : null;
  const [loaded, setLoaded] = useState<{ key: string; src: string | null } | null>(null);
  const key = wanted ? `${deviceId}\u0000${dir}\u0000${wanted}` : null;
  useEffect(() => {
    if (!wanted || !key) return;
    let live = true;
    void loadProjectImage(deviceId, dir, wanted).then((src) => {
      if (live) setLoaded({ key, src });
    });
    return () => {
      live = false;
    };
  }, [wanted, key, deviceId, dir]);
  if (isProjectImageDraft(icon)) return icon;
  return key && loaded?.key === key ? loaded.src : null;
}

/** The colors a gradient runs through; projects.css has their values. */
export function projectGradientStops(color: ProjectIconColor): string[] {
  return Array.from({ length: projectIconGradientStopCount(color) }, (_, index) => `var(--project-stop-${index})`);
}

/**
 * A project's icon as its device stores it. Without one, what the device finds for the project
 * when `automatic`, and otherwise its initials, colored as on Desktop.
 */
export function ProjectIcon({
  icon,
  name,
  deviceId,
  dir,
  size = 28,
  inline = false,
  automatic = false,
  online = false,
}: {
  icon: string | null;
  name: string;
  deviceId: string;
  dir: string;
  size?: number;
  inline?: boolean;
  /** The device looks for an icon where none was chosen. */
  automatic?: boolean;
  online?: boolean;
}) {
  const gradientId = `project-icon-${useId().replace(/\W/g, '')}`;
  const chosen = useProjectImage(icon, deviceId, dir);
  const { found } = useAutomaticProjectIcon(deviceId, dir, automatic && icon === null, online);
  const image = chosen ?? (found?.candidate ? null : found?.image);
  const textScale = (text: string) => (Array.from(text).length < 2 ? 0.64 : 0.57);
  const frame = (color: ProjectIconColor, body: React.ReactNode, extra = '', inlineScale = 0.64) => (
    <span
      className={`nara-project-icon${extra}${inline ? ' is-inline' : ''}`}
      data-color={color}
      style={{
        width: inline && inlineScale < 0.64 ? 'auto' : size,
        minWidth: size,
        height: size,
        paddingInline: inline && inlineScale < 0.64 ? 2 : undefined,
        fontSize: Math.round(size * (inline ? (extra === ' is-emoji' ? 0.86 : inlineScale) : 0.42)),
      }}
      aria-hidden="true"
    >
      {body}
    </span>
  );

  if (image) return frame('default', <img src={image} alt="" />, ' is-image');

  const symbol = parseProjectSymbol(icon);
  if (symbol) {
    const { node, filled } = projectSymbolDrawing(symbol.name, symbol.color);
    const paint = isProjectIconGradient(symbol.color) ? `url(#${gradientId})` : 'currentColor';
    const stops = projectGradientStops(symbol.color);
    const glyph = inline ? size : Math.round(size * 0.58);
    return frame(
      symbol.color,
      <svg
        width={glyph}
        height={glyph}
        viewBox="0 0 24 24"
        fill={filled ? paint : 'none'}
        stroke={filled ? 'none' : paint}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {stops.length > 0 && (
          <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={3} y1={3} x2={21} y2={21}>
            {stops.map((stopColor, index) => (
              <stop key={stopColor} offset={index / (stops.length - 1)} style={{ stopColor }} />
            ))}
          </linearGradient>
        )}
        {projectSymbolPaintNode(node, paint).map(([tag, attrs], index) =>
          createElement(tag, { ...attrs, key: index }),
        )}
      </svg>,
      ' is-symbol',
    );
  }

  const letters = parseProjectLetters(icon);
  if (letters) return frame(letters.color, letters.text, '', textScale(letters.text));

  // Anything else the device stores as an icon is a single emoji.
  if (icon && !icon.includes(':')) return frame('default', icon, ' is-emoji');

  const initials = defaultProjectLetters(name);
  return frame(defaultProjectColor(name), initials, '', textScale(initials));
}

/** The icon of a project on the Projects page. */
export function ProjectSummaryIcon({ project, size }: { project: ProjectSummary; size: number }) {
  return (
    <ProjectIcon
      icon={project.icon}
      name={project.name}
      deviceId={project.deviceId}
      dir={project.dir}
      size={size}
      automatic={project.findsIcon && !project.iconUnreadable}
      online={project.deviceOnline}
    />
  );
}
