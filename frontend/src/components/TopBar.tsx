import { useI18n, type Lang } from '../i18n';

export type Role = 'officer' | 'collector' | 'squad';
export type AppView = 'terrain' | 'operations';

export function TopBar({ role, onRole, view, onView }: {
  role: Role; onRole: (r: Role) => void; view: AppView; onView: (v: AppView) => void;
}) {
  const { t, lang, setLang } = useI18n();
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">◈</span>
        <div>
          <div className="brand-title">{t('app_title')}</div>
          <div className="brand-sub">{t('app_subtitle')}</div>
        </div>
      </div>
      <nav className="topbar-nav" aria-label="Main navigation">
        {(['operations', 'terrain'] as AppView[]).map((v) => (
          <button key={v} className={view === v ? 'active' : ''} onClick={() => onView(v)}>
            {t(v === 'terrain' ? 'nav_terrain' : 'nav_operations')}
          </button>
        ))}
      </nav>
      <div className="topbar-right">
        <label className="field-inline">
          {t('role')}
          <select value={role} onChange={(e) => onRole(e.target.value as Role)}>
            <option value="officer">{t('role_officer')}</option>
            <option value="collector">{t('role_collector')}</option>
            <option value="squad">{t('role_squad')}</option>
          </select>
        </label>
        <div className="lang-toggle" role="group" aria-label="Language">
          {(['en', 'mr'] as Lang[]).map((l) => (
            <button key={l} className={lang === l ? 'active' : ''} onClick={() => setLang(l)}>
              {l === 'en' ? 'EN' : 'मराठी'}
            </button>
          ))}
        </div>
        <span className="byline">Jensen-vdia Energies</span>
      </div>
    </header>
  );
}
