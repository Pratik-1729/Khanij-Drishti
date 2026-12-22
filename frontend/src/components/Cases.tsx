import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle, CircleDot, Clock3, Download, FileText, Fingerprint, History, ShieldCheck, XCircle } from 'lucide-react';
import { caseApi, type CaseDetail, type CaseDoc, type CaseFact, type CaseListItem } from '../api';
import { useI18n } from '../i18n';
import { SimTag } from './leaseShared';
import { BasisChip } from './HaltQueue';
import { NoticeText } from './NoticeText';

const STEPS = ['open', 'notice_drafted', 'notice_approved'] as const;
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '–';
const short = (sha: string) => `${sha.slice(0, 12)}…${sha.slice(-6)}`;

function FactState({ status }: { status: CaseFact['status'] }) {
  const { t } = useI18n();
  const icon = status === 'approved' ? <CheckCircle2 size={13} /> : status === 'rejected' ? <XCircle size={13} /> : <Clock3 size={13} />;
  const cls = status === 'approved' ? 'accepted' : status === 'rejected' ? 'rejected' : 'needs_review';
  return <span className={`review-state ${cls}`}>{icon}{t(`fact_${status}` as never)}</span>;
}

function CaseSteps({ status }: { status: string }) {
  const { t } = useI18n();
  const at = Math.max(0, STEPS.indexOf(status as typeof STEPS[number]));
  return <ol className="case-steps" aria-label={t('case_progress')}>
    {STEPS.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'current' : ''} aria-current={i === at ? 'step' : undefined}>
      {i < at ? <CheckCircle2 size={14} /> : i === at ? <CircleDot size={14} /> : <Circle size={14} />}
      {t(`case_status_${s}` as never)}
    </li>)}
  </ol>;
}

/** Phase 7 case file: officer reviews proposed facts, drafts EN/MR documents from approved facts only,
 *  and approves a draft for issue. Every step lands in the audit trail; the system never sends anything. */
export default function Cases({ district, officer, caseId, onCase }: {
  district: string; officer: string; caseId: string | null; onCase: (id: string) => void;
}) {
  const { t, lang: uiLang } = useI18n();
  const [list, setList] = useState<CaseListItem[] | null>(null);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [rev, setRev] = useState(0);
  const [picked, setPicked] = useState<Record<string, 'approve' | 'reject'>>({});
  const [kind, setKind] = useState<CaseDoc['kind']>('halt_order');
  const [lang, setLang] = useState<'en' | 'mr'>('mr');
  const [text, setText] = useState<string | null>(null);
  const [manifest, setManifest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    caseApi.cases().then((r) => {
      setList(r);
      const mine = r.filter((c) => !district || c.district === district);
      if ((!caseId || !r.some((c) => c.case_id === caseId)) && mine[0]) onCase(mine[0].case_id);
    }).catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [district, rev]);

  useEffect(() => {
    let live = true;
    setManifest(null);
    if (!caseId) { setDetail(null); return; }
    caseApi.case(caseId).then((d) => {
      if (!live) return;
      setDetail(d); setPicked({});
      const kinds = new Set(d.documents.filter((x) => x.status !== 'superseded').map((x) => x.kind));
      if (kinds.size && !kinds.has(kind)) setKind([...kinds][0]);
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, rev]);

  const current = useMemo(() => detail?.documents.filter((d) => d.kind === kind && d.status !== 'superseded') ?? [], [detail, kind]);
  const doc = current.find((d) => d.lang === lang) ?? null;

  useEffect(() => {
    let live = true;
    setText(null);
    if (!doc) return;
    caseApi.docText(doc.url).then((x) => live && setText(x)).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [doc?.doc_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); setRev((x) => x + 1); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };

  const proposed = detail?.facts.filter((f) => f.status === 'proposed') ?? [];
  const approvedFacts = detail?.facts.filter((f) => f.status === 'approved') ?? [];
  const shown = (list ?? []).filter((c) => !district || c.district === district);
  const closed = detail?.status === 'closed';

  return <section className="screen-page">
    <header className="screen-heading">
      <div>
        <div className="eyebrow">{t('flow_f5_case')} · {district || t('all_districts')}</div>
        <h1>{t('cases_title')}</h1>
        <p>{t('cases_description')}</p>
      </div>
      {detail && <div className="screen-heading-meta"><CaseSteps status={detail.status} /></div>}
    </header>
    {error && <div className="error" role="alert">{error}</div>}

    <div className="three-pane case-layout">
      <div className="pane list-pane">
        <div className="pane-head"><h2>{t('cases_list')}</h2><span className="muted">{shown.length}</span></div>
        {!list ? <div className="pane-empty">{t('loading')}</div>
          : !shown.length ? <div className="pane-empty">{t('cases_empty')}</div>
            : <ul className="rank-list">{shown.map((c) => <li key={c.case_id}>
              <button type="button" className={`rank-item ${c.case_id === caseId ? 'selected' : ''}`}
                aria-current={c.case_id === caseId ? 'true' : undefined} onClick={() => onCase(c.case_id)}>
                <span className="rank-no"><FileText size={13} /></span>
                <span className="rank-body">
                  <span className="rank-top">{c.case_id}<span className="state-pill">{t(`case_status_${c.status}` as never) || c.status}</span></span>
                  <span className="rank-sub">{c.lease_id} · {c.district}</span>
                  <span className="rank-sub">{t(`origin_${c.origin.type}` as never) || c.origin.type} · {when(c.created_at)}</span>
                </span>
              </button>
            </li>)}</ul>}
      </div>

      <div className="pane detail-pane case-main">
        {!detail ? <div className="pane-empty">{t('cases_pick')}</div> : <>
          <div className="halt-head">
            <div>
              <div className="section-label">{detail.case_id}</div>
              <h2 className="halt-lease">{detail.lease.lessee} <SimTag /></h2>
              <div className="muted">{detail.lease_id} · {detail.lease.mineral} · {t('valid')} {detail.lease.valid_from} → {detail.lease.valid_to}
                {' · '}{detail.period_start} → {detail.period_end}</div>
            </div>
          </div>
          {detail.origin.basis && <div className="flag-row">{detail.origin.basis.map((b) => <BasisChip key={b} basis={b} />)}</div>}

          <div>
            <div className="section-label">{t('facts_title')}</div>
            <p className="muted">{t('facts_note')}</p>
            <ul className="fact-list">{detail.facts.map((f) => <li key={f.fact_id} className={`fact ${f.status}`}>
              <div className="fact-top">
                <strong>{f.fact_id}</strong>
                <span className="muted">{t(`fact_kind_${f.kind}` as never) || f.kind.replace(/_/g, ' ')}</span>
                <FactState status={f.status} />
              </div>
              <p lang={uiLang}>{uiLang === 'mr' ? f.statement_mr : f.statement_en}</p>
              <div className="fact-foot">
                <span className="muted">{f.sources.length} {t('source_records')}{f.reviewed_by ? ` · ${f.reviewed_by}` : ''}</span>
                {typeof f.data?.evidence_sha256 === 'string' && <a className="link-btn" href={caseApi.evidenceUrl(detail.case_id, f.fact_id)}
                  download title={`SHA-256 ${f.data.evidence_sha256}`}><Download size={13} /> {t('evidence_file')}</a>}
                {f.status === 'proposed' && !closed && <div className="seg" role="radiogroup" aria-label={`${f.fact_id} ${t('decision')}`}>
                  {(['approve', 'reject'] as const).map((d) => <button key={d} type="button" role="radio" aria-checked={picked[f.fact_id] === d}
                    className={picked[f.fact_id] === d ? 'on' : ''}
                    onClick={() => setPicked((p) => ({ ...p, [f.fact_id]: d }))}>{t(`fact_${d}` as never)}</button>)}
                </div>}
              </div>
            </li>)}</ul>
            {proposed.length > 0 && !closed && <div className="panel-actions">
              <button type="button" className="btn primary" disabled={busy || !Object.keys(picked).length}
                onClick={() => run(() => caseApi.reviewFacts(detail.case_id, {
                  officer, approve: Object.keys(picked).filter((k) => picked[k] === 'approve'),
                  reject: Object.keys(picked).filter((k) => picked[k] === 'reject'),
                }))}><ShieldCheck size={14} />{t('facts_save')}</button>
              <span className="muted">{Object.keys(picked).length} / {proposed.length} {t('facts_marked')}</span>
            </div>}
          </div>

          <div className="notice-card">
            <div className="notice-head">
              <div className="seg" role="tablist" aria-label={t('document')}>
                {(['halt_order', 'show_cause_notice'] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={kind === k}
                  className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{t(`doc_${k}` as never)}</button>)}
              </div>
              <div className="seg" role="tablist" aria-label={t('language')}>
                <button type="button" role="tab" aria-selected={lang === 'mr'} className={lang === 'mr' ? 'on' : ''} onClick={() => setLang('mr')}>मराठी</button>
                <button type="button" role="tab" aria-selected={lang === 'en'} className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>English</button>
              </div>
            </div>
            {!doc ? <div className="pane-empty">{t('doc_none')}</div> : <>
              <div className="notice-meta">
                <span className={`doc-state ${doc.status}`}>{doc.status === 'approved' ? <CheckCircle2 size={13} /> : <Clock3 size={13} />}
                  {t(`doc_status_${doc.status}` as never) || doc.status}</span>
                <span className="muted">{t('built_from')} {doc.fact_ids.join(', ')}</span>
                <span className="muted mono" title={doc.sha256}><Fingerprint size={12} /> {short(doc.sha256)}</span>
              </div>
              <div className="notice-paper">{text == null ? <div className="muted">{t('loading')}</div> : <NoticeText text={text} lang={doc.lang} />}</div>
            </>}
            {!closed && <div className="panel-actions">
              <button type="button" className="btn ghost" disabled={busy || !approvedFacts.length}
                onClick={() => run(() => caseApi.draft(detail.case_id, { officer, kind }))}>
                <FileText size={14} />{current.length ? t('doc_redraft') : t('doc_draft')}</button>
              {doc && doc.status === 'draft' && <button type="button" className="btn primary" disabled={busy}
                onClick={() => run(() => caseApi.approveDoc(detail.case_id, doc.doc_id, officer))}>
                <CheckCircle2 size={14} />{t('doc_approve')} ({doc.lang === 'mr' ? 'मराठी' : 'English'})</button>}
            </div>}
            <p className="disclaimer">{t('doc_disclaimer')}</p>
          </div>
        </>}
      </div>

      <div className="pane detail-pane">
        {!detail ? <div className="pane-empty">{t('cases_pick')}</div> : <>
          <div>
            <div className="section-label">{t('manifest_title')}</div>
            <p className="muted">{t('manifest_note')}</p>
            <div className="hash-box"><Fingerprint size={14} /><code title={detail.manifest_sha256}>{detail.manifest_sha256}</code></div>
            <button type="button" className="btn ghost" onClick={() => manifest ? setManifest(null)
              : caseApi.manifest(detail.case_id).then((m) => setManifest(JSON.stringify(m, null, 2))).catch((e) => setError(String(e)))}>
              {manifest ? t('manifest_hide') : t('manifest_show')}</button>
            {manifest && <pre className="manifest-json">{manifest}</pre>}
          </div>
          <div>
            <div className="section-label"><History size={12} /> {t('audit_trail')}</div>
            <ol className="audit-trail">{[...detail.audit_trail].reverse().map((a, i) => <li key={i}>
              <span className="audit-dot" aria-hidden />
              <div><strong>{t(`audit_${a.action}` as never) || a.action.replace(/_/g, ' ')}</strong>
                <div className="muted">{a.actor} · {when(a.at)}</div></div>
            </li>)}</ol>
          </div>
        </>}
      </div>
    </div>
  </section>;
}
