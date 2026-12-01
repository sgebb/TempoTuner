import { useCallback, useEffect, useState } from 'react';
import { canOfferPush, disablePush, enablePush, isPushEnabled, onPushStateChange } from '../lib/push';

export type PushState = 'hidden' | 'on' | 'off' | 'busy';

/** The daily-notification toggle's state — 'hidden' where push can't work. */
export function usePush(): { state: PushState; toggle: () => Promise<void> } {
  const [state, setState] = useState<PushState>('hidden');

  const refresh = useCallback(async () => {
    if (await isPushEnabled()) setState('on');
    else setState((await canOfferPush()) ? 'off' : 'hidden');
  }, []);

  useEffect(() => {
    void refresh();
    return onPushStateChange(() => void refresh());
  }, [refresh]);

  const toggle = useCallback(async () => {
    const was = state;
    setState('busy');
    if (was === 'on') await disablePush();
    else await enablePush();
    await refresh();
  }, [state, refresh]);

  return { state, toggle };
}
