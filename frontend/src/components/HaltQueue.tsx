import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, FolderOpen, Gavel, RefreshCw, XCircle } from 'lucide-react';
import { caseApi, leaseApi, type HaltRec, type LeaseRisk } from '../api';
import { useI18n } from '../i18n';
import { RiskBadge, SimTag } from './leaseShared';

type Tab = 'pending' | 'approved' | 'rejected';

export function DecisionState({ status }: { status: string }) {
  const { t } = useI18n();
  const icon = status === 'approved' ? <CheckCircle2 size={13} /> : status === 'rejected' ? <XCircle size={13} /> : <Clock3 size={13} />;
  return <span className={`decision-state ${status}`}>{icon}{t(`decision_${status}` as never) || status}</span>;
}

export function BasisChip({ basis }: { basis: string }) {
  const { t } = useI18n();
  return <span className="flag-chip critical"><AlertTriangle size={13} />{t(`factor_${basis}` as never) || basis.replace(/_/g, ' ')}</span>;
}

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '–';

/** Phase 7: the system only recommends a halt; an officer approves (opening a case) or rejects, always with a reason. */
export default function HaltQueue({ district, officer, onOpenCase }: {
  district: string; officer: string; onOpenCase: (caseId: string) => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('pending');
  const [recs, setRecs] = useState<HaltRec[] | null>(null);
  const [districtOf, setDistrictOf] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<string | null>(null);
  const [risk, setRisk] = useState<(LeaseRisk & { disclaimer: string }) | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rev, setRev] = useState(0);

  useEffect(() => {
    leaseApi.risk().then((r) => setDistrictOf(Object.fromEntries(r.leases.map((l) => [l.lease_id, l.district]))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let live = true;
    setRecs(null);
    caseApi.halts(tab).then((r) => {
      if (!live) return;
      setRecs(r);
      setSel((cur) => (cur && r.some((x) => x.rec_id === cur) ? cur : null));
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [tab, rev]);

  const shown = (recs ?? []).filter((r) => !district || !districtOf[r.lease_id] || districtOf[r.lease_id] === district);
  const rec = shown.find((r) => r.rec_id === sel) ?? shown[0] ?? null;

  useEffect(() => {
    let live = true;
    setRisk(null); setReason(''); setNotice(null);
    if (!rec) return;
    caseApi.leaseRisk(rec.lease_id).then((r) => live && setRisk(r)).catch(() => undefined);
    return () => { live = false; };
  }, [rec?.rec_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const scan = async () => {
    setBusy(true); setError(null);
    try {
      const r = await caseApi.scan(district || undefined);
      setNotice(t('halt_scan_result').replace('{n}', String(r.created.length)).replace('{m}', String(r.already_pending.length)));
      setTab('pending'); setRev((x) => x + 1);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };

  const decide = async (decision: 'approve' | 'reject') => {
    if (!rec || reason.trim().length < 5) return;
    setBusy(true); setError(null);
    try {
      const r = await caseApi.decide(rec.rec_id, { decision, officer, reason: reason.trim() });
      setRev((x) => x + 1);
      if (decision === 'approve' && r.case_id) onOpenCase(r.case_id);
      else setNotice(t('halt_rejected_note'));
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };

  return <section className="screen-page">
    <header className="screen-heading">
      <div>
        <div className="eyebrow">{t('flow_f5_halt')} · {district || t('all_districts')}</div>
        <h1>{t('halt_title')}</h1>
        <p>{t('halt_description')}</p>
      </div>
      <div className="screen-heading-meta">
        <div className="seg" role="tablist" aria-label={t('halt_title')}>
          {(['pending', 'approved', 'rejected'] as Tab[]).map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k}
            className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`decision_${k}` as never)}</button>)}
        </div>
        <button type="button" className="btn ghost" onClick={scan} disabled={busy}><RefreshCw size={14} />{t('halt_scan')}</button>
      </div>
    </header>
    {error && <div className="error" role="alert">{error}</div>}
    {notice && <div className="sample-notice" role="status">{notice}</div>}

    <div className="two-pane halt-layout">
      <div className="pane list-pane">
        <div className="pane-head"><h2>{t(`halt_list_${tab}` as never)}</h2><span className="muted">{shown.length}</span></div>
        {!recs ? <div className="pane-empty">{t('loading')}</div>
          : !shown.length ? <div className="pane-empty">{t('halt_empty')}</div>
            : <ul className="rank-list">
              {shown.map((r) => <li key={r.rec_id}>
                <button type="button" className={`rank-item ${rec?.rec_id === r.rec_id ? 'selected' : ''}`}
                  aria-current={rec?.rec_id === r.rec_id ? 'true' : undefined} onClick={() => setSel(r.rec_id)}>
                  <span className="rank-no"><Gavel size={13} /></span>
                  <span className="rank-body">
                    <span className="rank-top">{r.lease_id}<RiskBadge score={r.score} level={r.level} /></span>
                    <span className="flag-row">{r.basis.map((b) => <BasisChip key={b} basis={b} />)}</span>
                    <span className="rank-sub">{districtOf[r.lease_id] ?? ''} · {t('raised')} {when(r.created_at)}</span>
                    {r.status !== 'pending' && <span className="rank-sub"><DecisionState status={r.status} /> {r.decided_by} · {when(r.decided_at)}</span>}
                  </span>
                </button>
              </li>)}
            </ul>}
      </div>

      <div className="pane detail-pane">
        {!rec ? <div className="pane-empty">{t('halt_pick')}</div> : <>
          <div className="halt-head">
            <div>
              <div className="section-label">{t('halt_recommendation')}</div>
              <h2 className="halt-lease">{rec.lease_id} <SimTag /></h2>
              <div className="muted">{rec.period.start} → {rec.period.end} · {rec.period.months} {t('months')}</div>
            </div>
            <DecisionState status={rec.status} />
          </div>
          <div className="flag-row">{rec.basis.map((b) => <BasisChip key={b} basis={b} />)}</div>

          <div>
            <div className="section-label">{t('risk_why')}</div>
            {!risk ? <div className="muted">{t('loading')}</div> : <table className="factor-table">
              <thead><tr><th>{t('factor')}</th><th className="num">{t('points')}</th><th>{t('evidence')}</th></tr></thead>
              <tbody>{risk.factors.filter((f) => f.points > 0).map((f) => <tr key={f.factor}>
                <td>{t(`factor_${f.factor}` as never) || f.factor}</td>
                <td className="num">{f.points.toFixed(1)} / {f.weight}</td>
                <td>{f.detail}<div className="muted">{f.sources.length} {t('source_records')}</div></td>
              </tr>)}</tbody>
              <tfoot><tr><td>{t('risk_score')}</td><td className="num"><strong>{Math.round(risk.score)}</strong> / 100</td><td /></tr></tfoot>
            </table>}
          </div>

          {rec.status === 'pending' ? <div className="decision-form">
            <label className="field">
              <span>{t('decision_reason')} <em className="req">{t('required')}</em></span>
              <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('decision_reason_hint')} />
            </label>
            <div className="panel-actions">
              <button type="button" className="btn primary" disabled={busy || reason.trim().length < 5} onClick={() => decide('approve')}>
                <CheckCircle2 size={14} />{t('halt_approve')}
              </button>
              <button type="button" className="btn ghost" disabled={busy || reason.trim().length < 5} onClick={() => decide('reject')}>
                <XCircle size={14} />{t('halt_reject')}
              </button>
            </div>
            <p className="muted">{t('halt_approve_note')} {t('acting_as')} {officer}.</p>
          </div> : <div className="decision-done">
            <div className="section-label">{t('decision')}</div>
            <p><DecisionState status={rec.status} /> {t('by')} {rec.decided_by} · {when(rec.decided_at)}</p>
            {rec.reason && <blockquote>{rec.reason}</blockquote>}
            {rec.case_id && <button type="button" className="btn primary" onClick={() => onOpenCase(rec.case_id!)}>
              <FolderOpen size={14} />{t('open_case_btn')} {rec.case_id}</button>}
          </div>}
          <p className="disclaimer">{risk?.disclaimer ?? t('halt_disclaimer')}</p>
        </>}
      </div>
    </div>
  </section>;
}
