import { AlertTriangle, BadgeCheck, FileCheck2, Mountain } from 'lucide-react';
import type { Kpis } from '../api';
import { fmtInt } from '../format';
import { useI18n } from '../i18n';

export function KpiStrip({ kpis }: { kpis: Kpis | null }) {
  const { t } = useI18n();
  if (!kpis) return <div className="overview-metrics" aria-label={t('loading_metrics')}>
    {[0, 1, 2, 3].map((item) => <div className="metric-skeleton" key={item} />)}
  </div>;
  const tiles = [
    { label: t('kpi_alerts'), value: fmtInt(kpis.alerts_total), detail: t('records_in_scope'), icon: AlertTriangle, tone: 'warning' },
    { label: t('kpi_verified'), value: fmtInt(kpis.alerts_verified), detail: t('status_from_sample'), icon: BadgeCheck, tone: 'success' },
    { label: t('kpi_volume_review'), value: `${fmtInt(kpis.excess_volume_m3)} m³`, detail: t('preliminary_only'), icon: Mountain, tone: 'info' },
    { label: t('kpi_notices'), value: fmtInt(kpis.notices_issued), detail: t('sample_records_only'), icon: FileCheck2, tone: 'neutral' },
  ];
  return (
    <div className="overview-metrics" aria-label={t('district_summary')}>
      {tiles.map(({ label, value, detail, icon: Icon, tone }) => (
        <article className="metric-card" key={label}>
          <div className={`metric-icon ${tone}`}><Icon size={18} strokeWidth={1.9} /></div>
          <div className="metric-copy"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>
        </article>
      ))}
      {kpis.simulated && <span className="metrics-sample-tag">{t('sample_data')}</span>}
    </div>
  );
}
