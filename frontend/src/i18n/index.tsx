import { createContext, useContext, useState, type ReactNode } from 'react';
import en from './en.json';
import mr from './mr.json';

export type Lang = 'en' | 'mr';
type Key = keyof typeof en;
const DICTS: Record<Lang, Record<Key, string>> = { en, mr };

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: (k: Key) => string }>({
  lang: 'en', setLang: () => {}, t: (k) => en[k],
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('lang') as Lang) || 'en');
  const change = (l: Lang) => { localStorage.setItem('lang', l); setLang(l); };
  const t = (k: Key) => DICTS[lang][k] ?? en[k];
  return <Ctx.Provider value={{ lang, setLang: change, t }}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
