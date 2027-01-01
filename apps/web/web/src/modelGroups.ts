import type { ModelGroupOption } from './types';

/** The model groups of a computer, as far as a picker needs them. */
export function parseModelGroups(raw: unknown): readonly ModelGroupOption[] {
  const routes = (raw as { routes?: unknown } | null | undefined)?.routes;
  if (!Array.isArray(routes)) return [];
  return routes.slice(0, 32).flatMap((route: { id?: unknown; name?: unknown } | null) =>
    typeof route?.id === 'string' && route.id && typeof route.name === 'string' && route.name.trim()
      ? [{ id: route.id, name: route.name.trim() }]
      : [],
  );
}
