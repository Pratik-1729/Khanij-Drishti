import { useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';
import { Button } from './ui/Button';

type Health = { status: 'online' | 'offline' | 'unknown'; online_workers: number; live_processes: number; active_jobs: number; last_seen_at?: string | null };
type Job = { jobId: string; jobToken: string; status: string; progress: number; attemptCount: number; maxAttempts: number;
  resultMessage?: string; errorMessage?: string; cancelRequested?: boolean };
const TERMINAL = ['complete', 'failed', 'rejected', 'cancelled'];

async function readJob(jobId: string, jobToken: string): Promise<Omit<Job, 'jobId' | 'jobToken'>> {
  const r = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { headers: { 'X-Job-Token': jobToken } });
  const s = await r.json() as { status?: string; progress?: number; attempt_count?: number; max_attempts?: number;
    cancel_requested?: boolean; result_summary?: { message?: string }; error_message?: string | null; detail?: string };
  if (!r.ok) throw new Error(s.detail || `Could not read job status (HTTP ${r.status}).`);
  return { status: s.status ?? 'unknown', progress: s.progress ?? 0, attemptCount: s.attempt_count ?? 0, maxAttempts: s.max_attempts ?? 3,
    resultMessage: s.result_summary?.message, errorMessage: s.error_message ?? undefined, cancelRequested: s.cancel_requested ?? false };
}

/** Operator diagnostics: worker heartbeat and safe RabbitMQ checks. Nothing here changes DEMs or case records. */
export default function SystemPage() {
  const { t } = useI18n();
  const [health, setHealth] = useState<Health>({ status: 'unknown', online_workers: 0, live_processes: 0, active_jobs: 0 });
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refreshHealth = async () => {
    try {
      const r = await fetch('/api/worker/status');
      if (!r.ok) throw new Error();
      setHealth(await r.json() as Health);
    } catch { setHealth((h) => ({ ...h, status: 'unknown' })); }
  };
  useEffect(() => { void refreshHealth(); const id = window.setInterval(() => void refreshHealth(), 15000); return () => window.clearInterval(id); }, []);

  const poll = async (jobId: string, jobToken: string, limit = 60) => {
    for (let i = 0; i < limit; i += 1) {
      await new Promise((r) => window.setTimeout(r, 700));
      const next = await readJob(jobId, jobToken);
      setJob({ jobId, jobToken, ...next });
      if (TERMINAL.includes(next.status)) return true;
    }
    return false;
  };

  const run = async (opts: { simulate_retry?: boolean; simulate_permanent_failure?: boolean; simulate_slow?: boolean }) => {
    if (busy) return;
    setBusy(true); setError(''); setJob(null);
    try {
      const r = await fetch('/api/jobs/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ simulate_retry: false, simulate_permanent_failure: false, simulate_slow: false, ...opts }) });
      const q = await r.json() as { job_id?: string; job_access_token?: string; detail?: string };
      if (!r.ok || !q.job_id || !q.job_access_token) throw new Error(q.detail || `Could not queue job (HTTP ${r.status}).`);
      setJob({ jobId: q.job_id, jobToken: q.job_access_token, status: 'queued', progress: 0, attemptCount: 0, maxAttempts: 3 });
      if (!await poll(q.job_id, q.job_access_token)) setError(t('sys_still_running'));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!job || TERMINAL.includes(job.status) || job.cancelRequested) return;
    try {
      const r = await fetch(`/api/jobs/${encodeURIComponent(job.jobId)}/cancel`, { method: 'POST', headers: { 'X-Job-Token': job.jobToken } });
      const b = await r.json() as { status?: string; message?: string; detail?: string };
      if (!r.ok) throw new Error(b.detail || `HTTP ${r.status}`);
      setJob((j) => j && { ...j, cancelRequested: true, resultMessage: b.message,
        status: b.status === 'cancelled' ? 'cancelled' : j.status, progress: b.status === 'cancelled' ? 100 : j.progress });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const retry = async () => {
    if (!job || job.status !== 'failed' || busy) return;
    setBusy(true); setError('');
    try {
      const r = await fetch(`/api/jobs/${encodeURIComponent(job.jobId)}/retry`, { method: 'POST', headers: { 'X-Job-Token': job.jobToken } });
      const b = await r.json() as { detail?: string };
      if (!r.ok) throw new Error(b.detail || `HTTP ${r.status}`);
      if (!await poll(job.jobId, job.jobToken, 600)) setError(t('sys_still_running'));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };

  const refresh = async () => {
    if (!job) return;
    try { setJob({ ...job, ...await readJob(job.jobId, job.jobToken) }); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  return <section className="screen-page system-page">
    <header className="screen-heading"><div>
      <div className="eyebrow">{t('nav_group_act')}</div>
      <h1>{t('nav_system')}</h1>
      <p>{t('sys_desc')}</p>
    </div></header>
    <section className="pane system-pane">
      <div className="pane-head"><h2><Activity size={16} /> {t('sys_worker')}</h2>
        <Button variant="ghost" onClick={() => void refreshHealth()}><RefreshCw size={14} /> {t('sys_refresh')}</Button></div>
      <div className={`terrain-worker-health ${health.status}`} role="status">
        <span className="terrain-worker-health-dot" />
        <div><b>{t(`sys_status_${health.status}` as never)}</b>
          <small>{health.status === 'offline'
            ? (health.live_processes ? t('sys_no_broker') : t('sys_no_heartbeat'))
            : `${health.online_workers} ${t('sys_consuming')} · ${health.active_jobs} ${t('sys_active')}`}</small></div>
      </div>
    </section>
    <section className="pane system-pane">
      <div className="pane-head"><h2>{t('sys_checks')}</h2></div>
      <p className="muted">{t('sys_checks_note')}</p>
      <div className="system-actions">
        <Button variant="outline" disabled={busy} onClick={() => void run({})}>{t('sys_run_check')}</Button>
        <Button variant="outline" disabled={busy} onClick={() => void run({ simulate_retry: true })}>{t('sys_test_retry')}</Button>
        <Button variant="outline" disabled={busy} onClick={() => void run({ simulate_permanent_failure: true })}>{t('sys_test_dead')}</Button>
        <Button variant="outline" disabled={busy} onClick={() => void run({ simulate_slow: true })}>{t('sys_test_cancel')}</Button>
      </div>
      {job && <div className={`terrain-worker-status ${job.status}`} aria-live="polite">
        <div><b>{job.status.replaceAll('_', ' ')}</b><span>{job.progress}%</span></div>
        <progress value={job.progress} max={100} aria-label={t('sys_progress')} />
        <small>{t('sys_attempt')} {job.attemptCount}/{job.maxAttempts}</small>
        {job.resultMessage && <p>{job.resultMessage}</p>}
        {job.errorMessage && <p>{job.errorMessage}</p>}
      </div>}
      {error && <p className="terrain-worker-error" role="status">{error}</p>}
      <div className="system-actions">
        {job && !TERMINAL.includes(job.status) && <Button variant="ghost" disabled={job.cancelRequested} onClick={() => void cancel()}>
          {job.cancelRequested ? t('sys_cancel_requested') : t('sys_cancel')}</Button>}
        {job && !busy && !TERMINAL.includes(job.status) && <Button variant="ghost" onClick={() => void refresh()}>{t('sys_refresh_job')}</Button>}
        {job?.status === 'failed' && <Button variant="outline" disabled={busy} onClick={() => void retry()}>{t('sys_retry_failed')}</Button>}
      </div>
    </section>
  </section>;
}
