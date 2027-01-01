import { parseModelFavoriteMutation, type ModelFavoriteMutation } from '@cindy/device-link';
import type {
  ModelPickerCatalog,
  ModelPickerItem,
  ModelSelectionState,
} from '../modelPickerPure';

export type FavoriteChoice = Omit<ModelSelectionState, 'itemId'>;

export function favoriteChoiceKey(item: ModelPickerItem, choice: FavoriteChoice): string {
  return JSON.stringify([
    item.agentDeviceId ?? '',
    item.providerId,
    item.modelId,
    choice.harness,
    choice.effort,
    choice.speed,
  ]);
}

const rowsByChoice = new WeakMap<readonly ModelPickerItem[], Map<string, ModelPickerItem[]>>();

function indexByChoice(primaryItems: readonly ModelPickerItem[]): Map<string, ModelPickerItem[]> {
  let index = rowsByChoice.get(primaryItems);
  if (!index) {
    index = new Map();
    for (const row of primaryItems) {
      const key = favoriteChoiceKey(row, {
        harness: row.defaultHarness,
        effort: row.defaultEffort,
        speed: row.defaultSpeed,
      });
      index.set(key, [...(index.get(key) ?? []), row]);
    }
    rowsByChoice.set(primaryItems, index);
  }
  return index;
}

/** The favorite row that holds this exact choice, the row itself first. */
export function favoriteHolding(
  catalog: ModelPickerCatalog,
  item: ModelPickerItem,
  choice: FavoriteChoice,
): ModelPickerItem | undefined {
  const held = indexByChoice(catalog.primaryItems).get(favoriteChoiceKey(item, choice));
  return held?.find((favorite) => favorite.id === item.id) ?? held?.[0];
}

/**
 * What the star on a row does: remove the favorite that already holds this exact choice, or add
 * one. Null when the computer cannot store it.
 */
export function favoriteMutation(
  catalog: ModelPickerCatalog,
  item: ModelPickerItem,
  choice: FavoriteChoice,
): ModelFavoriteMutation | null {
  const { favorites } = catalog;
  const target = item.favoriteTarget;
  if (!favorites || !target || item.offline) return null;
  const saved = favoriteHolding(catalog, item, choice);
  const expected = saved && favorites.items.find((favorite) => favorite.uid === saved.favoriteUid);
  if (expected) return { kind: 'remove', expected };
  try {
    const added: ModelFavoriteMutation = {
      kind: 'add',
      item: {
        ...target,
        agent: choice.harness === 'codex' || choice.harness === 'pi' ? choice.harness : 'cc',
        ...(choice.effort ? { effort: choice.effort } : {}),
        ...(choice.speed ? { fast: choice.speed } : {}),
      },
    };
    parseModelFavoriteMutation(added);
    return added;
  } catch {
    return null;
  }
}
