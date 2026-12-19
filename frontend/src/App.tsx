import { lazy, Suspense, useState } from 'react';
import { TopBar, type AppView, type Role } from './components/TopBar';

const TerrainWorkbench = lazy(() => import('./components/TerrainWorkbench').then((m) => ({ default: m.TerrainWorkbench })));
const OperationsDashboard = lazy(() => import('./components/OperationsDashboard'));

export default function App() {
  const [role, setRole] = useState<Role>('officer');
  const [view, setView] = useState<AppView>('terrain');

  return (
    <div className="app">
      <TopBar role={role} onRole={setRole} view={view} onView={setView} />
      <Suspense fallback={<div className="terrain-loading">Loading workspace…</div>}>
        {view === 'terrain' ? <TerrainWorkbench /> : <OperationsDashboard />}
      </Suspense>
    </div>
  );
}
