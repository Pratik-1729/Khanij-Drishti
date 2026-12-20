import { lazy, Suspense, useEffect, useState } from 'react';
import { Activity, LayoutDashboard, Mountain, ShieldCheck } from 'lucide-react';
import { TopBar, type AppView, type Role } from './components/TopBar';
import { WorkflowStepper } from './components/WorkflowStepper';
import { useI18n } from './i18n';

const TerrainWorkbench = lazy(() => import('./components/TerrainWorkbench').then((m) => ({ default: m.TerrainWorkbench })));
const OperationsDashboard = lazy(() => import('./components/OperationsDashboard'));
type Theme = 'light' | 'dark';

export default function App() {
  const { t } = useI18n();
  const [role, setRole] = useState<Role>('officer');
  const [view, setView] = useState<AppView>('operations');
  const [search, setSearch] = useState('');
  const [theme, setTheme] = useState<Theme>(() => localStorage.getItem('kd-theme') === 'dark' ? 'dark' : 'light');

  useEffect(() => {
    localStorage.setItem('kd-theme', theme);
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="app-shell" data-theme={theme}>
      <a className="skip-link" href="#main-content">Skip to workspace</a>
      <aside className="app-sidebar" aria-label="Application navigation">
        <a className="sidebar-brand" href="#main-content" aria-label="KhanijDrishti home">
          <span className="brand-symbol"><Mountain size={21} strokeWidth={2.4} /></span>
          <span className="sidebar-brand-copy"><strong>{t('app_title')}</strong><small>{t('app_subtitle')}</small></span>
        </a>
        <div className="jurisdiction-card">
          <span className="jurisdiction-icon"><ShieldCheck size={16} /></span>
          <span><small>{t('jurisdiction')}</small><strong>{t('maharashtra')}</strong></span>
        </div>
        <div className="sidebar-section-label">{t('workspace')}</div>
        <nav className="side-nav" aria-label={t('workspace')}>
          <button type="button" className={view === 'operations' ? 'active' : ''} aria-current={view === 'operations' ? 'page' : undefined} onClick={() => setView('operations')}>
            <LayoutDashboard size={18} /><span>{t('district_overview')}</span>
          </button>
          <button type="button" className={view === 'terrain' ? 'active' : ''} aria-current={view === 'terrain' ? 'page' : undefined} onClick={() => setView('terrain')}>
            <Mountain size={18} /><span>{t('terrain_evidence')}</span>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <div className="environment-chip"><span className="environment-dot" /><span>{t('sample_environment')}</span></div>
          <div className="sidebar-help"><span className="help-icon"><Activity size={16} /></span><span><strong>{t('decision_support')}</strong><small>{t('officer_review_required')}</small></span></div>
        </div>
      </aside>
      <div className="app-main">
        <TopBar role={role} onRole={setRole} view={view} theme={theme}
          onTheme={() => setTheme((current) => current === 'light' ? 'dark' : 'light')}
          search={search} onSearch={setSearch} />
        <div className="app-content" id="main-content" tabIndex={-1}>
          <WorkflowStepper view={view} />
          <Suspense fallback={<div className="terrain-loading">{t('loading_workspace')}</div>}>
            {view === 'terrain' ? <TerrainWorkbench theme={theme} /> : <OperationsDashboard search={search} theme={theme} />}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
