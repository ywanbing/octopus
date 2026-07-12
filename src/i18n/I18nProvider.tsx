import { ConfigProvider } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { messages, resolveLocale, type Locale, type LocaleMode, type MessageDictionary } from './messages';

const STORAGE_KEY = 'octopus.locale';

type I18nValue = {
  locale: Locale;
  mode: LocaleMode;
  setMode(mode: LocaleMode): void;
  t: MessageDictionary;
  formatDate(value: string | Date): string;
  formatDateTime(value: string | Date): string;
  formatNumber(value: number): string;
};

const I18nContext = createContext<I18nValue | null>(null);

function readStoredMode(): LocaleMode {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === 'zh-CN' || stored === 'en' ? stored : 'system';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<LocaleMode>(readStoredMode);
  const locale = resolveLocale(mode, navigator.language);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setMode = useCallback((next: LocaleMode) => {
    if (next === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, next);
    setModeState(next);
  }, []);

  const value = useMemo<I18nValue>(() => ({
    locale,
    mode,
    setMode,
    t: messages[locale],
    formatDate: (input) => new Intl.DateTimeFormat(locale).format(new Date(input)),
    formatDateTime: (input) => new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(input)),
    formatNumber: (input) => new Intl.NumberFormat(locale).format(input),
  }), [locale, mode, setMode]);

  return <I18nContext.Provider value={value}>
    <ConfigProvider locale={locale === 'zh-CN' ? zhCN : enUS}>{children}</ConfigProvider>
  </I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}
