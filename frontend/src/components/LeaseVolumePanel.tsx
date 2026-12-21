import { useEffect, useMemo, useState } from 'react';
import { FileCheck2, FolderOpen, LoaderCircle, Ruler } from 'lucide-react';
import type { MultiPolygon, Polygon } from 'geojson';
import { caseApi, leaseApi, type CaseListItem, type LeaseVolume, type StoredDem, type VolumeZone } from '../api';
import { useI18n } from '../i18n';
import { Button } from './ui/Button';
import { SimTag } from './leaseShared';
import type { TerrainOutline } from './CesiumTerrainView';

const m3k = (v: number) => (v / 1000).toLocaleString('en-IN', { maximumFractionDigits: v < 10000 ? 1 : 0 });
const haOf = (m2: number) => (m2 / 10000).toLocaleString('en-IN', { maximumFractionDigits: 1 });

function rings(g: Polygon | MultiPolygon): [number, number][][] {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return polys.flatMap((p) => p.map((r) => r.map(([x, y]) => [x, y] as [number, number])));
}

function cssVar(name: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** Step 3 of flows F2/F3: stored DEM pair for one lease, cut and fill split inside the lease and in its ring. */
export function LeaseVolumePanel({ leaseId, officer, theme, onLease, onResult, onOutlines, onOpen }: {
  leaseId: string | null; officer: string; theme: 'light' | 'dark';
  onLease: (id: string) => void; onResult: (v: LeaseVolume | null) => void;
  onOutlines: (o: TerrainOutline[]) => void; onOpen: (view: 'cases') => void;
}) {
  const { t } = useI18n();
  const [leaseIds, setLeaseIds] = useState<string[]>([]);
  const [dems, setDems] = useState<StoredDem[] | null>(null);
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const [volume, setVolume] = useState<LeaseVolume | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cases, setCases] = useState<CaseListItem[]>([]);
  const [caseId, setCaseId] = useState('');
  const [attachMsg, setAttachMsg] = useState('');

  useEffect(() => { leaseApi.leases().then((fc) => setLeaseIds(fc.features.map((f) => f.properties.lease_id).sort())).catch(() => {}); }, []);

  useEffect(() => {
    setDems(null); setVolume(null); onResult(null); setError(''); setAttachMsg('');
    if (!leaseId) { onOutlines([]); return; }
    let live = true;
    leaseApi.lease(leaseId).then((d) => {
      if (!live) return;
      onOutlines([
        { id: 'ring', rings: rings(d.audit_buffer.geometry), color: theme === 'dark' ? '#C9D1CD' : '#3D4A45', dashed: true },
        { id: 'lease', rings: rings(d.lease.geometry), color: cssVar('--lease-line', '#176B62') },
      ]);
    }).catch(() => {});
    leaseApi.dems(leaseId).then((r) => {
      if (!live) return;
      setDems(r.dems);
      if (r.dems.length >= 2) {
        const b = r.dems[0].name, a = r.dems[r.dems.length - 1].name;
        setBefore(b); setAfter(a);
        void measure(b, a);
      }
    }).catch((e) => live && setError(String(e.message ?? e)));
    caseApi.cases().then((all) => {
      if (!live) return;
      const open = all.filter((c) => c.lease_id === leaseId && c.status !== 'closed');
      setCases(open); setCaseId(open[0]?.case_id ?? '');
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaseId, theme]);

  async function measure(b = before, a = after) {
    if (!leaseId || !b || !a) return;
    setBusy(true); setError(''); setAttachMsg('');
    try {
      const v = await leaseApi.volume(leaseId, { before: b, after: a });
      setVolume(v); onResult(v);
    } catch (e) {
      setVolume(null); onResult(null); setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function attach() {
    if (!volume) return;
    setBusy(true); setAttachMsg(''); setError('');
    try {
      let target = caseId;
      if (!target) {
        const c = await leaseApi.openCase({ lease_id: volume.lease_id, officer, note: 'Opened from Measure volume' });
        target = c.case_id;
        setCases((cs) => [...cs, { ...c } as CaseListItem]); setCaseId(target);
      }
      const out = await caseApi.attachTerrain(target, { officer, before: volume.before.name, after: volume.after.name, min_change_m: volume.min_change_m });
      const fact = [...out.facts].reverse().find((f) => f.kind === 'terrain_volume');
      setAttachMsg(`${fact?.fact_id ?? ''} → ${target}`);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  const pairOk = useMemo(() => {
    const b = dems?.find((d) => d.name === before), a = dems?.find((d) => d.name === after);
    return !!b && !!a && b.name !== a.name && b.end_year <= a.end_year;
  }, [dems, before, after]);

  const zoneRow = (label: string, z: VolumeZone) => <tr>
    <th scope="row">{label}</th>
    <td><b>{m3k(z.cut_m3)}</b><small> ± {m3k(z.cut_unc_m3)}</small><span className="mv-sub">{haOf(z.cut_area_m2)} ha · max {z.max_cut_m} m</span></td>
    <td><b>{m3k(z.fill_m3)}</b><small> ± {m3k(z.fill_unc_m3)}</small><span className="mv-sub">{haOf(z.fill_area_m2)} ha</span></td>
  </tr>;

  return <>
    <section className="terrain-panel-section mv-section">
      <div className="terrain-panel-section-title"><span>01</span><b>{t('mv_lease_and_dems')}</b></div>
      <label className="mv-field"><span>{t('mv_lease')}</span>
        <select value={leaseId ?? ''} onChange={(e) => e.target.value && onLease(e.target.value)}>
          {!leaseId && <option value="">{t('mv_pick_lease')}</option>}
          {leaseIds.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>
      {leaseId && dems && dems.length < 2 && <p className="mv-note">{t('mv_no_dems')}</p>}
      {leaseId && dems && dems.length >= 2 && <>
        <div className="mv-pair">
          <label className="mv-field"><span>{t('mv_before')}</span>
            <select value={before} onChange={(e) => setBefore(e.target.value)}>
              {dems.map((d) => <option key={d.name} value={d.name}>{d.label} · {d.period}</option>)}
            </select></label>
          <label className="mv-field"><span>{t('mv_after')}</span>
            <select value={after} onChange={(e) => setAfter(e.target.value)}>
              {dems.map((d) => <option key={d.name} value={d.name}>{d.label} · {d.period}</option>)}
            </select></label>
        </div>
        {!pairOk && <p className="mv-note warn" role="status">{t('mv_pair_order')}</p>}
        <p className="mv-note vintage"><b>{t('mv_vintage_title')}</b> {t('mv_vintage_note')}</p>
        <Button variant="primary" disabled={busy || !pairOk} onClick={() => void measure()}>
          {busy ? <LoaderCircle className="terrain-loader-icon" size={15} /> : <Ruler size={15} />}{busy ? t('mv_measuring') : t('measure_volume')}
        </Button>
      </>}
      {error && <p className="mv-note warn" role="alert">{error}</p>}
    </section>

    {volume && <section className="terrain-panel-section mv-section" aria-live="polite">
      <div className="terrain-panel-section-title"><span>02</span><b>{t('mv_results')}</b></div>
      <p className="mv-meta">{volume.before.label} {volume.before.period} → {volume.after.label} {volume.after.period}
        {' · '}{volume.years_between} {t('mv_years')}</p>
      <table className="mv-table">
        <thead><tr><th scope="col"><span className="sr-only">{t('mv_zone')}</span></th>
          <th scope="col">{t('mv_cut')}<small> {t('mv_unit')}</small></th><th scope="col">{t('mv_fill')}<small> {t('mv_unit')}</small></th></tr></thead>
        <tbody>
          {zoneRow(t('mv_zone_lease'), volume.zones.lease)}
          {zoneRow(`${t('mv_zone_ring')} ${volume.ring_m} m`, volume.zones.ring)}
        </tbody>
      </table>
      <dl className="mv-params">
        <div><dt>{t('mv_threshold')}</dt><dd>{volume.min_change_m} m <small>(2σ)</small></dd></div>
        <div><dt>{t('mv_sigma')}</dt><dd>{volume.sigma_m} m</dd></div>
        <div><dt>{t('mv_offset')}</dt><dd>{volume.bias_m > 0 ? '+' : ''}{volume.bias_m} m</dd></div>
      </dl>
      <p className="mv-note">{t('mv_unc_note')} {t('mv_fill_note')}</p>
      <details className="terrain-quality-details mv-method"><summary>{t('mv_method')}</summary>
        {Object.entries(volume.formulas).map(([k, v]) => <div key={k}><b>{k.replace(/_/g, ' ')}</b><span>{v}</span></div>)}
        <div><b>{t('mv_sigma')}</b><span>{volume.sigma_source} · {volume.stable_cells.toLocaleString('en-IN')} cells</span></div>
        <div><b>{t('evidence_source')}</b><span>{volume.sources.join(' · ')}</span></div>
      </details>
      <div className="mv-attach">
        <label className="mv-field"><span>{t('mv_attach_case')}</span>
          <select value={caseId} onChange={(e) => setCaseId(e.target.value)}>
            {cases.map((c) => <option key={c.case_id} value={c.case_id}>{c.case_id}</option>)}
            <option value="">{t('mv_new_case')}</option>
          </select></label>
        <Button variant="outline" disabled={busy} onClick={() => void attach()}><FileCheck2 size={15} />{t('mv_attach')}</Button>
      </div>
      {attachMsg && <p className="mv-note ok" role="status">{t('mv_attached')} {attachMsg}.{' '}
        <button type="button" className="link-btn" onClick={() => onOpen('cases')}><FolderOpen size={13} /> {t('mv_open_cases')}</button></p>}
      {volume.simulated_lease && <p className="mv-foot"><SimTag /> {t('mv_sim_lease')}</p>}
    </section>}
  </>;
}
