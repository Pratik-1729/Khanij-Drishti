import type { Kpis } from '../api';
import { fmtCrore, fmtInt } from '../format';
import { useI18n } from '../i18n';

export function KpiStrip({ kpis }: { kpis: Kpis | null }) {
  const { t } = useI18n();
  if (!kpis) return null;
  const tiles = [
    [t('kpi_alerts'), fmtInt(kpis.alerts_total)],
    [t('kpi_verified'), kpis.verified_share == null ? '–' : `${Math.round(kpis.verified_share * 100)}%`],
    [t('kpi_penalty'), fmtCrore(kpis.penalty_inr)],
    [t('kpi_days'), kpis.median_days_activity_to_notice == null ? '–' : String(kpis.median_days_activity_to_notice)],
  ];
  return (
    <div className="kpis">
      {tiles.map(([label, value]) => (
        <div className="kpi" key={label}>
          <div className="kpi-value">{value}</div>
          <div className="kpi-label">{label}</div>
        </div>
      ))}
      {kpis.simulated && <span className="tag sim kpi-tag">{t('simulated')}</span>}
    </div>
  );
}
