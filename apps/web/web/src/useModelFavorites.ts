import { useEffect, useRef, useState } from 'react';
import type { ModelFavoriteMutation } from '@cindy/device-link';
import { api } from './api';
import type { MessageKey } from './i18n';
import { favoriteChoiceKey, favoriteMutation } from './modelPicker';
import type { FavoriteChoice, ModelPickerCatalog, ModelPickerItem } from './modelPicker';
import { readHostErrorCode } from './net/channelErrors';

export interface FavoriteStar {
  on: boolean;
  pending: boolean;
  toggle: () => void;
}

/**
 * Stars for the rows of one picker. A star shows its new state at once, while the list itself
 * only follows what the computer returns, so a refusal has nothing but the star to take back.
 */
export function useModelFavorites(catalog: ModelPickerCatalog, open: boolean) {
  const deviceId = catalog.favorites?.deviceId ?? null;
  const [pending, setPending] = useState<{ deviceId: string; key: string; on: boolean } | null>(null);
  const [failure, setFailure] = useState<{ deviceId: string; key: MessageKey } | null>(null);
  const pendingRef = useRef(pending);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    if (!open) setFailure(null);
  }, [open]);

  const apply = async (key: string, mutation: ModelFavoriteMutation) => {
    if (!deviceId || pendingRef.current?.deviceId === deviceId) return;
    const mine = { deviceId, key, on: mutation.kind === 'add' };
    pendingRef.current = mine;
    setPending(mine);
    setFailure(null);
    try {
      await api.applyModelFavorite(deviceId, mutation);
    } catch (error) {
      if (openRef.current) {
        const changed =
          mutation.kind === 'remove' && readHostErrorCode(error) === 'PRECONDITION_FAILED';
        setFailure({
          deviceId,
          key: changed ? 'modelPicker.favoriteChanged' : 'modelPicker.favoriteFailed',
        });
      }
    } finally {
      if (pendingRef.current === mine) {
        pendingRef.current = null;
        setPending(null);
      }
    }
  };

  const current = pending?.deviceId === deviceId ? pending : null;
  return {
    busy: current !== null,
    failure: failure?.deviceId === deviceId ? failure.key : null,
    starFor(item: ModelPickerItem, choice: FavoriteChoice): FavoriteStar | null {
      const mutation = favoriteMutation(catalog, item, choice);
      if (!mutation) return null;
      const key = favoriteChoiceKey(item, choice);
      const isPending = current?.key === key;
      return {
        on: isPending ? current.on : mutation.kind === 'remove',
        pending: isPending,
        toggle: () => void apply(key, mutation),
      };
    },
  };
}
