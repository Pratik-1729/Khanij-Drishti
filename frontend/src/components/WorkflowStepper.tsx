import { useI18n } from '../i18n';
import type { AppView } from './TopBar';

const steps = ['workflow_monitor', 'workflow_change', 'workflow_volume', 'workflow_reconcile', 'workflow_case'] as const;

export function WorkflowStepper({ view }: { view: AppView }) {
  const { t } = useI18n();
  const current = view === 'system' ? 0 : view === 'operations' || view === 'iccc' ? 1 : view === 'terrain' || view === 'twin' ? 3 : view === 'recon' ? 4 : view === 'halts' || view === 'cases' ? 5 : 2;
  return (
    <nav className="workflow-strip" aria-label={t('workflow_label')}>
      <ol>
        {steps.map((key, index) => {
          const number = index + 1;
          const isCurrent = number === current;
          return (
            <li key={key} className={isCurrent ? 'current' : ''} aria-current={isCurrent ? 'step' : undefined}>
              <span className="workflow-number" aria-hidden="true">{String(number).padStart(2, '0')}</span>
              <span>{t(key)}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
