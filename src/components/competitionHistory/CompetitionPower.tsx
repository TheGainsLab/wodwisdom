/**
 * Reads the member's power figures once from the server (competition-power)
 * and shares them with the Power tab, the workout detail and the share card.
 * Nothing about power is worked out in the browser.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { CompetitionPowerContext, POWER_UNREAD, type PowerAnswer, type PowerState } from '../../lib/competitionPower';

export function CompetitionPowerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PowerState>({ status: 'loading' });
  // A new object each time the figures should be read again.
  const [token, setToken] = useState<object>({});
  const refresh = useCallback(() => setToken({}), []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.functions.invoke<{ power?: PowerAnswer; error?: string }>(
        'competition-power', { body: {} },
      );
      if (cancelled) return;
      if (error || !data?.power) setState({ status: 'failed', error: data?.error ?? POWER_UNREAD });
      else setState({ status: 'ready', answer: data.power });
    })();
    return () => { cancelled = true; };
  }, [token]);
  return <CompetitionPowerContext.Provider value={{ state, refresh }}>{children}</CompetitionPowerContext.Provider>;
}
