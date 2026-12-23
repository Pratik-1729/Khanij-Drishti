import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleHelp, Info } from 'lucide-react';
import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';
import { envApi, leaseApi, type EcCondition, type EcStatus, type LeaseDetail, type LeaseEnvironment, type LeaseProps } from '../api';
import { useI18n } from '../i18n';
import { boundsOf, GeoCanvas, GeoPath, ScaleBar } from './GeoCanvas';
import { SimTag } from './leaseShared';

const STATUSES: EcStatus[] = ['complied', 'partly_complied', 'not_complied', 'not_verified'];

/** Flow F6: outside-ring change, clearance records and the EC-condition checklist. Screening only. */
export default function Environment({ district, officer, leaseId, onLease }: {
  district: string; officer: string; leaseId: string | null; onLease: (id: string) => void;
}) {
  const { t } = useI18n();
  const [leases, setLeases] = useState<FeatureCollection<Polygon | MultiPolygon, LeaseProps> | null>(null);
  const [data, setData] = useState<{ env: LeaseEnvironment; detail: LeaseDetail } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    leaseApi.leases({ district: district || undefined }).then((fc) => {
      if (!live) return;
      setLeases(fc);
      if (fc.features[0] && !fc.features.some((f) => f.properties.lease_id === leaseId)) onLease(fc.features[0].properties.lease_id);
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [district]);

  useEffect(() => {
    let live = true;
    setData(null); setError(null);
    if (!leaseId) return;
    Promise.all([envApi.environment(leaseId), leaseApi.lease(leaseId)])
      .then(([env, detail]) => live && setData({ env, detail })).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [leaseId]);

  // A saved row replaces only its own condition, and only while its lease is still shown.
  const saved = (id: string, row: EcCondition) => setData((d) => d && d.env.lease_id === id
    ? { ...d, env: { ...d.env, checklist: d.env.checklist.map((c) => c.condition_id === row.condition_id ? row : c) } } : d);

  const env = data?.env;
  const bounds = data ? boundsOf([data.detail.audit_buffer.geometry]) : null;
  const tiles = env ? [
    { k: 'env_veg' as const, v: env.change.veg_loss_outside_ha, flag: env.thresholds.veg_loss_flag_ha },
    { k: 'env_forest' as const, v: env.change.forest_loss_outside_ha, flag: env.thresholds.veg_loss_flag_ha },
    { k: 'env_bare' as const, v: env.change.new_bare_outside_ha, flag: null },
    { k: 'env_water' as const, v: env.change.water_change_ha, flag: env.thresholds.water_change_flag_ha },
  ] : [];

  return <section className="screen-page env-page">
    <header className="screen-heading">
      <div>
        <div className="eyebrow">{t('flow_f6')} · {district || t('all_districts')}</div>
        <h1>{t('env_title')}</h1>
        <p>{t('env_description')}</p>
      </div>
      <div className="screen-heading-meta">
        {env?.simulated && <SimTag />}
        <label className="inline-select"><span>{t('lease')}</span>
          <select value={leaseId ?? ''} onChange={(e) => onLease(e.target.value)}>
            {leases?.features.map((f) => <option key={f.properties.lease_id} value={f.properties.lease_id}>
              {f.properties.lease_id} · {f.properties.mineral}</option>)}
          </select></label>
      </div>
    </header>
    {error && <div className="error" role="alert"><Info size={16} />{t('api_error')} <small>({error})</small></div>}
    {!data || !env ? !error && <div className="pane pane-empty">{t('loading')}</div> : <div className="two-pane env-layout">
      <main className="pane env-main">
        {bounds && <div className="env-map">
          <GeoCanvas bounds={bounds} label={t('env_map_label')}>
            <GeoPath geometry={data.detail.audit_buffer.geometry} className="env-ring" title={t('env_legend_ring')} />
            <GeoPath geometry={data.detail.lease.geometry} className="env-lease" title={t('env_legend_lease')} />
            <ScaleBar bounds={bounds} />
          </GeoCanvas>
        </div>}
        <div className="env-legend"><span><i />{t('env_legend_lease')}</span>
          <span><i className="ring" />{t('env_legend_ring')} ({data.detail.lease.properties.audit_buffer_m} m)</span></div>
        <div className="env-tiles">
          {tiles.map((x) => <div key={x.k} className="metric">
            <span className="metric-label">{t(x.k)}</span>
            <span className="metric-value">{x.v.toFixed(1)} ha</span>
            {x.flag != null && <span className="metric-foot">{x.v >= x.flag ? <AlertTriangle size={11} /> : <CheckCircle2 size={11} />} {t('env_flag_at')} ≥ {x.flag} ha</span>}
            <span className="metric-foot">{t('env_no_uncertainty')}</span>
          </div>)}
        </div>
        <p className="muted">{t('env_compared')} {env.change.before_date} → {env.change.after_date} · {env.change.source} · <code>{env.change.record_id}</code></p>
        <p className="muted">{t('env_map_note')}</p>
      </main>
      <aside className="pane detail-pane env-side" aria-label={t('env_checklist')}>
        <div className="section-label">{t('env_flags')}</div>
        <div className="env-flags">
          {env.flags.length ? env.flags.map((f) => <span key={f} className="state-pill review"><AlertTriangle size={12} />{t(`envflag_${f}` as never) || f}</span>)
            : <span className="state-pill ok"><CheckCircle2 size={12} />{t('env_no_flags')}</span>}
        </div>
        <div className="section-label">{t('env_clearances')}</div>
        <div className="env-cond"><strong>{t('env_ec')}</strong><span>{env.ec.ec_number} · {t('env_valid_to')} {env.ec.valid_to}</span><span className="muted">{env.ec.source}</span></div>
        <div className="env-cond"><strong>{t('env_cto')}</strong><span>{t('env_valid_to')} {env.cto.valid_to}{env.cto.renewal_applied ? ` · ${t('env_renewal')}` : ''}</span><span className="muted">{env.cto.source}</span></div>
        <div className="section-label">{t('env_checklist')}</div>
        {env.checklist.map((c) => <Condition key={`${env.lease_id}:${c.condition_id}`} leaseId={env.lease_id} officer={officer} c={c} onSaved={saved} />)}
        <p className="disclaimer">{env.disclaimer}</p>
      </aside>
    </div>}
  </section>;
}

function Condition({ leaseId, officer, c, onSaved }: {
  leaseId: string; officer: string; c: EcCondition; onSaved: (leaseId: string, row: EcCondition) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<EcStatus | ''>(c.officer_status ?? '');
  const [note, setNote] = useState(c.officer_note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = status !== (c.officer_status ?? '') || note !== (c.officer_note ?? '');

  const save = () => {
    if (!status) return;
    setBusy(true); setError(null);
    envApi.setCondition(leaseId, c.condition_id, { officer, status, note })
      .then((row) => onSaved(leaseId, row)).catch((e) => setError(String(e))).finally(() => setBusy(false));
  };

  return <div className={`env-cond ${c.auto_status}`}>
    <strong>{c.condition_id} · {t(`env_cond_${c.condition_id}` as never) || c.text}</strong>
    <span>{c.auto_status === 'fail' ? <AlertTriangle size={12} /> : c.auto_status === 'pass' ? <CheckCircle2 size={12} /> : <CircleHelp size={12} />}
      {' '}{t('env_auto')}: {t(`env_auto_${c.auto_status}`)}</span>
    {c.auto_detail && <span className="muted">{c.auto_detail}</span>}
    <div className="env-cond-form">
      <select aria-label={`${c.condition_id} ${t('env_officer_status')}`} value={status} onChange={(e) => setStatus(e.target.value as EcStatus)}>
        <option value="" disabled>{t('env_not_recorded')}</option>
        {STATUSES.map((s) => <option key={s} value={s}>{t(`ec_${s}`)}</option>)}
      </select>
      <input aria-label={`${c.condition_id} ${t('env_note')}`} placeholder={t('env_note')} value={note} onChange={(e) => setNote(e.target.value)} />
      <button type="button" className="btn sm" disabled={busy || !status || !dirty} onClick={save}>{t('env_save')}</button>
    </div>
    {c.officer && <span className="muted">{t('env_recorded_by')} {c.officer}{c.updated_at ? ` · ${c.updated_at.slice(0, 10)}` : ''}</span>}
    {error && <span className="error" role="alert">{error}</span>}
  </div>;
}
