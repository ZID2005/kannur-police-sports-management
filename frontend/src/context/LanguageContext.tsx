import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { Language } from '@/types';

const LEGACY_STORAGE_KEY = 'kcp_portal_language';

export interface LanguageContextValue {
  lang: Language;
  /** Lightweight English-only copy helper. */
  t: (en: string) => string;
}

const IDENTITY_T = (en: string): string => en;

const ENGLISH_CONTEXT_VALUE: LanguageContextValue = {
  lang: 'EN',
  t: IDENTITY_T,
};

const LanguageContext = createContext<LanguageContextValue>(ENGLISH_CONTEXT_VALUE);

function enforceEnglishEnvironment(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = 'en';
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }
}

enforceEnglishEnvironment();

export function LanguageProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    enforceEnglishEnvironment();
  }, []);

  return (
    <LanguageContext.Provider value={ENGLISH_CONTEXT_VALUE}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}
