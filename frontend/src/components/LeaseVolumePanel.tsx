import { useEffect, useMemo, useState } from 'react';
import { Crosshair, FileCheck2, FileUp, FolderOpen, History, LoaderCircle, RotateCcw, Ruler, Trash2 } from 'lucide-react';
import type { MultiPolygon, Polygon } from 'geojson';
import { BASE, caseApi, leaseApi, type CaseListItem, type LeaseVolume, type SavedVolumeRun, type StoredDem, type VolumeZone } from '../api';
import { useI18n } from '../i18n';
import { Button } from './ui/Button';
import { SimTag } from './leaseShared';
import type { TerrainOutline } from './CesiumTerrainView';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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

/** Two latest surveys when there are two; otherwise oldest and newest stored model. Never mixes by default. */
function defaultPair(dems: StoredDem[]): [string, string] | null {
  const surveys = dems.filter((d) => d.source === 'survey');
  if (surveys.length >= 2) return [surveys[surveys.length - 2].name, surveys[surveys.length - 1].name];
  const stored = dems.filter((d) => d.source !== 'survey');
  if (stored.length >= 2) return [stored[0].name, stored[stored.length - 1].name];
  return dems.length >= 2 ? [dems[0].name, dems[dems.length - 1].name] : null;
}

/** Run lease.volume on the worker and poll it; fall back to the synchronous endpoint if the queue is down. */
async function runVolume(leaseId: string, body: { before: string; after: string; force?: boolean; officer?: string },
  onProgress: (p: number, s: string) => void): Promise<LeaseVolume> {
  let job: { job_id: string; job_access_token: string };
  try {
    const r = await leaseApi.volumeJob(leaseId, body);
    if ('cached' in r) return r.result;  // measured before: the server returns the saved result
    job = r;
  } catch (e) {
    if ((e as { status?: number }).status === 503) { onProgress(50, 'sync'); return leaseApi.volume(leaseId, body); }
    throw e;
  }
  const headers = { 'X-Job-Token': job.job_access_token };
  for (let i = 0; i < 900; i += 1) {
    await new Promise((r) => window.setTimeout(r, i < 10 ? 500 : 1000));
    const r = await fetch(`${BASE}/jobs/${job.job_id}`, { headers });
    const s = await r.json() as { status: string; progress: number; error_message?: string | null };
    onProgress(s.progress ?? 0, s.status);
    if (s.status === 'complete') {
      const res = await fetch(`${BASE}/jobs/${job.job_id}/result`, { headers });
      if (!res.ok) throw new Error(`Could not load the volume result (HTTP ${res.status}).`);
      return res.json() as Promise<LeaseVolume>;
    }
    if (['failed', 'rejected', 'cancelled'].includes(s.status)) throw new Error(s.error_message || s.status);
  }
  throw new Error('The worker has not finished. Check System for worker health.');
}

/** Step 3 of flows F2/F3: stored DEM pair for one lease, cut and fill split inside the lease and in its ring. */
export function LeaseVolumePanel({ leaseId, officer, theme, onLease, onResult, onOutlines, onOpen, onFocus }: {
  leaseId: string | null; officer: string; theme: 'light' | 'dark';
  onLease: (id: string) => void; onResult: (v: LeaseVolume | null) => void;
  onOutlines: (o: TerrainOutline[]) => void; onOpen: (view: 'cases') => void;
  onFocus: (center: { longitude: number; latitude: number }, areaM2: number) => void;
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
  const [progress, setProgress] = useState<{ p: number; s: string } | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [surveyDate, setSurveyDate] = useState('');
  const [reload, setReload] = useState(0);
  const [runs, setRuns] = useState<SavedVolumeRun[]>([]);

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
    // Open on the lease's latest saved result; never measure automatically.
    Promise.all([leaseApi.dems(leaseId), leaseApi.volumeRuns(leaseId).catch(() => ({ runs: [] as SavedVolumeRun[] }))]).then(([r, saved]) => {
      if (!live) return;
      setDems(r.dems); setRuns(saved.runs);
      const names = new Set(r.dems.map((d) => d.name));
      const latest = saved.runs.find((x) => names.has(x.before) && names.has(x.after));
      const pair: [string, string] | null = latest ? [latest.before, latest.after] : defaultPair(r.dems);
      if (pair) { setBefore(pair[0]); setAfter(pair[1]); }
      if (latest && !reload) void openRun(latest.run_id);
    }).catch((e) => live && setError(String(e.message ?? e)));
    caseApi.cases().then((all) => {
      if (!live) return;
      const open = all.filter((c) => c.lease_id === leaseId && c.status !== 'closed');
      setCases(open); setCaseId(open[0]?.case_id ?? '');
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaseId, theme, reload]);

  async function openRun(runId: string) {
    if (!leaseId) return;
    setBusy(true); setError(''); setAttachMsg('');
    try {
      const v = await leaseApi.volumeRun(leaseId, runId);
      setBefore(v.before.name); setAfter(v.after.name); setVolume(v); onResult(v);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function measure(b = before, a = after, force = false) {
    if (!leaseId || !b || !a) return;
    setBusy(true); setError(''); setAttachMsg(''); setProgress({ p: 0, s: 'queued' });
    try {
      const v = await runVolume(leaseId, { before: b, after: a, force, officer }, (p, st) => setProgress({ p, s: st }));
      setVolume(v); onResult(v);
      leaseApi.volumeRuns(leaseId).then((r) => setRuns(r.runs)).catch(() => {});
    } catch (e) {
      setVolume(null); onResult(null); setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); setProgress(null); }
  }

  async function upload() {
    if (!leaseId || !file || !surveyDate) return;
    setBusy(true); setError('');
    try {
      const out = await leaseApi.uploadSurveyDem(leaseId, file, surveyDate, officer);
      setUploadOpen(false); setFile(null); setSurveyDate('');
      const r = await leaseApi.dems(leaseId);
      setDems(r.dems);
      const pair = defaultPair(r.dems);
      if (pair && pair[1] === out.name) { setBefore(pair[0]); setAfter(pair[1]); } else setAfter(out.name);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  async function remove(d: StoredDem) {
    if (!leaseId || !d.asset_id || !window.confirm(`${t('mv_delete_confirm')} ${d.filename ?? d.name}?`)) return;
    setBusy(true); setError('');
    try { await leaseApi.deleteSurveyDem(leaseId, d.asset_id); setReload((n) => n + 1); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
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

  const savedForPair = runs.some((r) => r.before === before && r.after === after && r.min_change_m === null);
  const optLabel = (d: StoredDem) => d.source === 'survey' ? `${t('mv_survey')} · ${d.period} · ${d.filename ?? ''}` : `${d.label} · ${d.period}`;
  const surveys = (dems ?? []).filter((d) => d.source === 'survey');
  const onlyGlobal = !!volume && volume.before.source === 'stored' && volume.after.source === 'stored';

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
      {leaseId && dems && <div className="mv-upload">
        {surveys.length > 0 && <ul className="mv-surveys" aria-label={t('mv_surveys')}>
          {surveys.map((d) => <li key={d.name}><span className="tag">{t('mv_survey')}</span>
            <span className="mv-survey-name" title={`SHA-256 ${d.sha256}`}>{d.period} · {d.filename}</span>
            <button type="button" className="icon-x" aria-label={`${t('mv_delete')} ${d.filename}`} disabled={busy} onClick={() => void remove(d)}><Trash2 size={13} /></button>
          </li>)}
        </ul>}
        {!uploadOpen ? <Button variant="outline" disabled={busy} onClick={() => setUploadOpen(true)}><FileUp size={14} /> {t('mv_upload')}</Button>
          : <div className="mv-upload-form">
            <label className="mv-field"><span>{t('mv_upload_file')}</span>
              <input type="file" accept=".tif,.tiff,image/tiff" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
            <label className="mv-field"><span>{t('mv_survey_date')}</span>
              <input type="date" value={surveyDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setSurveyDate(e.target.value)} /></label>
            <p className="mv-note">{t('mv_upload_note')}</p>
            <div className="mv-upload-actions">
              <Button variant="ghost" disabled={busy} onClick={() => { setUploadOpen(false); setFile(null); }}>{t('cancel')}</Button>
              <Button variant="primary" disabled={busy || !file || !surveyDate} onClick={() => void upload()}>
                {busy ? <LoaderCircle className="terrain-loader-icon" size={14} /> : <FileUp size={14} />} {t('mv_upload_save')}</Button>
            </div>
          </div>}
      </div>}
      {leaseId && dems && dems.length >= 2 && <>
        <div className="mv-pair">
          <label className="mv-field"><span>{t('mv_before')}</span>
            <select value={before} onChange={(e) => setBefore(e.target.value)}>
              {dems.map((d) => <option key={d.name} value={d.name}>{optLabel(d)}</option>)}
            </select></label>
          <label className="mv-field"><span>{t('mv_after')}</span>
            <select value={after} onChange={(e) => setAfter(e.target.value)}>
              {dems.map((d) => <option key={d.name} value={d.name}>{optLabel(d)}</option>)}
            </select></label>
        </div>
        {!pairOk && <p className="mv-note warn" role="status">{t('mv_pair_order')}</p>}
        {dems.some((d) => d.source === 'stored' && (d.name === before || d.name === after))
          && <p className="mv-note vintage"><b>{t('mv_vintage_title')}</b> {t('mv_vintage_note')}</p>}
        <Button variant="primary" disabled={busy || !pairOk} onClick={() => void measure()}>
          {busy ? <LoaderCircle className="terrain-loader-icon" size={15} /> : savedForPair ? <History size={15} /> : <Ruler size={15} />}
          {busy ? t('mv_measuring') : savedForPair ? t('mv_show_saved') : t('measure_volume')}
        </Button>
      </>}
      {leaseId && runs.length > 0 && <details className="mv-runs" open={runs.length > 1}>
        <summary>{t('mv_saved_runs')} ({runs.length})</summary>
        <ul>{runs.map((r) => <li key={r.run_id}>
          <button type="button" disabled={busy} aria-current={volume?.saved?.run_id === r.run_id || undefined} onClick={() => void openRun(r.run_id)}>
            <span>{r.summary.before_label} → {r.summary.after_label}</span>
            <small>{t('mv_zone_lease')}: {m3k(r.summary.lease_cut_m3)} ± {m3k(r.summary.lease_cut_unc_m3)} {t('mv_unit')} · {when(r.measured_at)}</small>
          </button></li>)}</ul>
      </details>}
      {progress && <div className="mv-progress" role="status" aria-live="polite">
        <div><span>{t(`mv_job_${progress.s}` as never) || progress.s}</span><b>{progress.p}%</b></div>
        <progress max={100} value={progress.p} aria-label={t('mv_progress')} />
      </div>}
      {error && <p className="mv-note warn" role="alert">{error}</p>}
    </section>

    {volume && <section className="terrain-panel-section mv-section" aria-live="polite">
      <div className="terrain-panel-section-title"><span>02</span><b>{t('mv_results')}</b></div>
      {volume.saved && <div className="mv-saved" role="status">
        <History size={14} aria-hidden />
        <span><b>{t('mv_saved_result')}</b> {when(volume.saved.measured_at)}{volume.saved.measured_by ? ` · ${volume.saved.measured_by}` : ''}</span>
        <Button variant="ghost" disabled={busy} onClick={() => void measure(volume.before.name, volume.after.name, true)}>
          <RotateCcw size={13} /> {t('mv_measure_again')}</Button>
      </div>}
      <p className="mv-meta">{volume.before.label} {volume.before.period} → {volume.after.label} {volume.after.period}
        {' · '}{(volume.days_between ?? 366) < 365 ? `${Math.max(1, Math.round((volume.days_between ?? 0) / 30.4))} ${t('mv_months')}` : `${volume.years_between} ${t('mv_years')}`}</p>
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
      {volume.patches?.length > 0 && <div className="mv-patches">
        <h3>{t('mv_patches')}</h3>
        <ol>{volume.patches.map((p) => <li key={p.id}>
          <button type="button" onClick={() => onFocus(p.center, p.area_m2)}>
            <Crosshair size={13} />
            <span className={`mv-zone ${p.zone}`}>{p.zone === 'lease' ? t('mv_zone_lease') : `${t('mv_zone_ring')} ${volume.ring_m} m`}</span>
            <b>{m3k(p.volume_m3)}</b><small> {t('mv_unit')} · {haOf(p.area_m2)} ha · {p.max_depth_m} m</small>
          </button></li>)}</ol>
        <p className="mv-note">{t('mv_patches_note')}</p>
      </div>}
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
      {onlyGlobal && <p className="mv-note vintage">{t('mv_global_only')}</p>}
      {volume.simulated_lease && <p className="mv-foot"><SimTag /> {t('mv_sim_lease')}</p>}
    </section>}
  </>;
}
