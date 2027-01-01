import type { AuthRegion } from '@cindy/auth-client';

export const REGION_PUBLIC_ENDPOINTS: Readonly<
  Record<
    AuthRegion,
    {
      authApiBaseUrl: string;
      agentNetApiBaseUrl: string;
      deviceLinkApiBaseUrl: string;
    }
  >
> = {
  cn: {
    authApiBaseUrl: 'https://auth.cindy.com.cn',
    agentNetApiBaseUrl: 'https://agent-net.cindy.com.cn',
    deviceLinkApiBaseUrl: 'https://device-link.cindy.com.cn',
  },
  global: {
    authApiBaseUrl: 'https://auth.cindy.app',
    agentNetApiBaseUrl: 'https://agent-net.cindy.app',
    deviceLinkApiBaseUrl: 'https://device-link.cindy.app',
  },
};
