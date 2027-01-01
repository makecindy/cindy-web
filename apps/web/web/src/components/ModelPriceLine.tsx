import { useContext, useEffect, useState } from 'react';
import { api } from '../api';
import { formatLocalizedNumber, useI18n, type SupportedLocale } from '../i18n';
import type { ModelPickerItem } from '../modelPicker';
import { PRICED_PROVIDER_ID, type ModelPrice } from '../modelPrices';
import { ProviderUsageScopeContext } from '../providerUsageScope';
import { ownGet } from '../record';

const priceDeviceOf = (item: ModelPickerItem, homeDeviceId: string | null): string | null =>
  item.providerId === PRICED_PROVIDER_ID && !item.offline
    ? (item.agentDeviceId ?? homeDeviceId)
    : null;

/** Prices as the computers that would run the models name them, read while the picker is open. */
export function useModelPrices(
  open: boolean,
  items: readonly ModelPickerItem[],
  homeDeviceId: string | null,
): (item: ModelPickerItem) => ModelPrice | null {
  const scope = useContext(ProviderUsageScopeContext);
  const listed = new Set(open ? items.map((item) => priceDeviceOf(item, homeDeviceId)) : []);
  const devices = scope?.runners.filter((runner) => runner.online && listed.has(runner.deviceId)) ?? [];
  const key = JSON.stringify([scope?.accountScope, ...devices.map((device) => device.deviceId)]);
  const [read, setRead] = useState<{ key: string; byDevice: Record<string, Record<string, ModelPrice>> }>();

  useEffect(() => {
    const [, ...deviceIds] = JSON.parse(key) as string[];
    let current = true;
    for (const deviceId of deviceIds) {
      // An older computer, or one that is not signed in to Cindy, names no price; none is shown.
      api.readModelPrices(deviceId).then(
        (prices) => {
          if (!current) return;
          setRead((last) => ({ key, byDevice: { ...last?.byDevice, [deviceId]: prices } }));
        },
        () => undefined,
      );
    }
    return () => {
      current = false;
      setRead(undefined);
    };
  }, [key]);

  return (item) => {
    const deviceId = priceDeviceOf(item, homeDeviceId);
    const prices = deviceId && read?.key === key ? read.byDevice[deviceId] : undefined;
    return (prices && ownGet(prices, item.modelId)) ?? null;
  };
}

const formatPrice = (value: number, locale: SupportedLocale) =>
  `$${formatLocalizedNumber(value, locale, { maximumFractionDigits: 4 })}`;

export function ModelPriceLine({ price, name }: { price: ModelPrice; name?: string }) {
  const { t, locale } = useI18n();
  let line = t('modelPicker.price', {
    input: formatPrice(price.input, locale),
    output: formatPrice(price.output, locale),
  });
  if (price.discount) {
    const percent = formatLocalizedNumber(price.discount, locale, {
      style: 'percent',
      maximumFractionDigits: 2,
    });
    line = t('modelPicker.priceDiscount', { price: line, percent });
  }
  return <div className="nara-model-price">{name ? `${name} · ${line}` : line}</div>;
}
