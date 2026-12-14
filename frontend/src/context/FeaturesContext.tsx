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

type FeatureFlagsResponse = Awaited<ReturnType<typeof configApi.getFeatures>>;
let cachedFeatures: FeatureFlagsResponse | null = null;
let inFlightFeaturesPromise: Promise<FeatureFlagsResponse> | null = null;

function loadFeaturesOnce(): Promise<FeatureFlagsResponse> {
  if (cachedFeatures) {
    return Promise.resolve(cachedFeatures);
  }
  if (!inFlightFeaturesPromise) {
    inFlightFeaturesPromise = configApi
      .getFeatures()
      .then((flags) => {
        cachedFeatures = flags;
        return flags;
      })
      .finally(() => {
        inFlightFeaturesPromise = null;
      });
  }
  return inFlightFeaturesPromise;
}

export function FeaturesProvider({ children }: { children: ReactNode }) {
  const [bookingRefundsEnabled, setBookingRefundsEnabled] = useState(
    () => Boolean(cachedFeatures?.bookingRefundsEnabled),
  );
  const [featuresLoaded, setFeaturesLoaded] = useState(() => Boolean(cachedFeatures));

  useEffect(() => {
    if (cachedFeatures) return undefined;
    let active = true;
    loadFeaturesOnce()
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
