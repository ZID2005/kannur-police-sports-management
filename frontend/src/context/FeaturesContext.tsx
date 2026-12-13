import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { configApi } from '@/api/client';

export interface FeaturesContextValue {
  bookingRefundsEnabled: boolean;
  featuresLoaded: boolean;
}

const DEFAULT_FEATURES_STATE: FeaturesContextValue = {
  bookingRefundsEnabled: false,
  featuresLoaded: false,
};

const FeaturesContext = createContext<FeaturesContextValue>(DEFAULT_FEATURES_STATE);

export function FeaturesProvider({ children }: { children: ReactNode }) {
  const [bookingRefundsEnabled, setBookingRefundsEnabled] = useState(false);
  const [featuresLoaded, setFeaturesLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    configApi
      .getFeatures()
      .then((flags) => {
        if (!active) return;
        setBookingRefundsEnabled(Boolean(flags?.bookingRefundsEnabled));
        setFeaturesLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setBookingRefundsEnabled(false);
        setFeaturesLoaded(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const value = useMemo(
    () => ({
      bookingRefundsEnabled,
      featuresLoaded,
    }),
    [bookingRefundsEnabled, featuresLoaded]
  );

  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures(): FeaturesContextValue {
  return useContext(FeaturesContext);
}
