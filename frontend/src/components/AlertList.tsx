import type { Feature, Point } from 'geojson';
import type { AlertProps } from '../api';
import { STATUS_COLOR, aoiLabel, fmtCrore, fmtInt, statusKey } from '../format';
import { useI18n } from '../i18n';

export interface Filters { district: string; status: string; outsideOnly: boolean }

interface Props {
  alerts: Feature<Point, AlertProps>[];
  districts: string[];
  filters: Filters;
  onFilters: (f: Filters) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  loading: boolean;
}

const STATUS_QUERY: Record<string, string> = {
  review: 'under review', pending: 'inspection pending', issued: 'notice issued',
};
export const statusQuery = (s: string) => STATUS_QUERY[s];

export function AlertList({ alerts, districts, filters, onFilters, selectedId, onSelect, loading }: Props) {
  const { t } = useI18n();
  return (
    <section className="alert-panel">
      <div className="panel-head">
        <div><h2>{t('alerts_for_review')}</h2><small className="queue-caution">{t('possible_activity')}</small></div>
        <span className="muted">{alerts.length} {t('count_shown')}</span>
      </div>
      <div className="filters">
        <select value={filters.district} onChange={(e) => onFilters({ ...filters, district: e.target.value })}>
          <option value="">{t('all_districts')}</option>
          {districts.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={filters.status} onChange={(e) => onFilters({ ...filters, status: e.target.value })}>
          <option value="">{t('all_statuses')}</option>
          <option value="review">{t('status_review')}</option>
          <option value="pending">{t('status_pending')}</option>
          <option value="issued">{t('status_issued')}</option>
        </select>
        <label className="check">
          <input type="checkbox" checked={filters.outsideOnly}
                 onChange={(e) => onFilters({ ...filters, outsideOnly: e.target.checked })} />
          {t('outside_permit_only')}
        </label>
      </div>
      <ul className="alerts">
        {loading && <li className="muted pad">{t('loading')}</li>}
        {!loading && alerts.length === 0 && <li className="muted pad">{t('no_alerts')}</li>}
        {alerts.map(({ properties: a }) => {
          const sk = statusKey(a.status);
          const selected = a.alert_id === selectedId;
          return (
            <li key={a.alert_id} className={selected ? 'alert selected' : 'alert'}>
              <button className="alert-summary" type="button" aria-expanded={selected}
                onClick={() => onSelect(a.alert_id)}>
                <span className="alert-row">
                  <span className="dot" style={{ background: STATUS_COLOR[sk] }} />
                  <b>{a.alert_id}</b>
                  <span className="muted">{a.district} · {aoiLabel(a.aoi_id)}</span>
                  {a.simulated && <span className="tag sim">{t('simulated')}</span>}
                </span>
                <span className="alert-nums">
                  <span><small>{t('measured')}</small> {fmtInt(a.measured_volume_m3)} ± {fmtInt(a.measured_unc_m3_1sigma)} m³</span>
                  <span><small>{t('indicative_estimate')}</small> {fmtCrore(a.penalty_estimate_inr)}</span>
                </span>
                <span className="alert-flags">
                  <span className="status" style={{ color: STATUS_COLOR[sk] }}>{t(`status_${sk}` as const)}</span>
                  {a.night_detections > 0 && <span className="flag">🌙 {t('night')} {a.night_detections}</span>}
                  {a.monsoon_detections > 0 && <span className="flag">🌧 {t('monsoon')} {a.monsoon_detections}</span>}
                  {a.outside_permit_detections > 0 && <span className="flag">⚠ {t('outside')} {a.outside_permit_detections}</span>}
                </span>
              </button>
              {selected && (
                <div className="alert-detail">
                  <span>{t('measured')}: {fmtInt(a.measured_volume_m3)} ± {fmtInt(a.measured_unc_m3_1sigma)} m³</span>
                  <span>{t('declared')}: {fmtInt(a.declared_etp_volume_m3)} m³</span>
                  <span className="muted">{a.permit_id}</span>
                  <button className="btn" disabled title="Case workflow is planned for a later phase">{t('open_case')}</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
