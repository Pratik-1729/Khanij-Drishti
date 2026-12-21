import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { ReconMonth } from '../api';
import { useI18n } from '../i18n';

export const fmtT = (n: number | null | undefined) => n == null ? '–'
  : Math.abs(n) >= 1e6 ? `${(n / 1e6).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Mt`
  : Math.abs(n) >= 1e3 ? `${(n / 1e3).toLocaleString('en-IN', { maximumFractionDigits: 1 })} kt`
  : `${Math.round(n).toLocaleString('en-IN')} t`;

export type SeriesKey = 'measured' | 'dispatched' | 'weighed' | 'declared';
export const SERIES: SeriesKey[] = ['measured', 'dispatched', 'weighed', 'declared'];

/**
 * Cumulative tonnes over the period: satellite/survey-measured (step, ±1σ band), e-TP dispatched,
 * weighbridge, MCDR declared, and the cumulative approved quota as a dashed reference line.
 * Gaps between lines are the reconciliation gaps; crossing the quota line is over-quota.
 */
export function ReconChart({ months }: { months: ReconMonth[] }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, e.contentRect.width)));
    ro.observe(box.current); return () => ro.disconnect();
  }, []);
  const H = 280, M = { l: 58, r: 112, t: 12, b: 28 };
  const iw = w - M.l - M.r, ih = H - M.t - M.b;

  const data = useMemo(() => {
    let m = 0, v = 0, d = 0, wb = 0, dc = 0, q = 0;
    return months.map((r) => {
      if (r.measured_t != null) { m += r.measured_t; v += (r.measured_unc_t_1sigma ?? 0) ** 2; }
      d += r.dispatched_t ?? 0; wb += r.weighed_t ?? 0; dc += r.declared_t ?? 0; q += r.allowed_t;
      return { month: r.month, measured: m, sigma: Math.sqrt(v), dispatched: d, weighed: wb, declared: dc, quota: q, after: r.after_expiry, row: r };
    });
  }, [months]);
  if (!data.length) return null;
  const n = data.length;
  const maxY = Math.max(...data.map((p) => Math.max(p.measured + p.sigma, p.dispatched, p.weighed, p.declared, p.quota))) * 1.06 || 1;
  const x = (i: number) => M.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (val: number) => M.t + ih - (val / maxY) * ih;
  const line = (k: SeriesKey | 'quota', step = false) => data.map((p, i) => {
    const pt = `${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`;
    if (i === 0) return `M${pt}`;
    return step ? `H${x(i).toFixed(1)}V${y(p[k]).toFixed(1)}` : `L${pt}`;
  }).join('');
  const band = (() => {
    const up = data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.measured + p.sigma).toFixed(1)}`).join('');
    const dn = [...data].reverse().map((p, j) => `L${x(n - 1 - j).toFixed(1)},${y(Math.max(0, p.measured - p.sigma)).toFixed(1)}`).join('');
    return `${up}${dn}Z`;
  })();
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  const firstAfter = data.findIndex((p) => p.after);

  // End labels: nudge apart so they never overlap.
  const last = data[n - 1];
  const ends = ([...SERIES, 'quota'] as const).map((k) => ({ k, y: y(last[k]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const hp = hover != null ? data[hover] : null;
  const label = (k: SeriesKey | 'quota') => t(`series_${k}` as never);

  return <div className="recon-chart" ref={box}>
    <ul className="chart-legend" aria-hidden="true">
      {SERIES.map((k) => <li key={k}><i className={`sw s-${k}`} />{label(k)}</li>)}
      <li><i className="sw s-quota" />{label('quota')}</li>
      <li><i className="sw s-band" />{t('measured_band')}</li>
    </ul>
    <svg width={w} height={H} role="img" aria-label={t('recon_chart_label')}>
      {firstAfter >= 0 && <g className="expiry-zone">
        <rect x={x(Math.max(0, firstAfter - 0.5))} y={M.t} width={x(n - 1) - x(Math.max(0, firstAfter - 0.5))} height={ih} />
        <text x={x(Math.max(0, firstAfter - 0.5)) + 6} y={M.t + 14}>{t('after_lease_expiry')}</text></g>}
      {ticks.map((v) => <g key={v} className="grid"><line x1={M.l} x2={M.l + iw} y1={y(v)} y2={y(v)} />
        <text x={M.l - 8} y={y(v) + 4} textAnchor="end">{fmtT(v)}</text></g>)}
      {data.map((p, i) => (i % Math.ceil(n / 8) === 0 || i === n - 1) &&
        <text key={p.month} className="axis-x" x={x(i)} y={H - 8} textAnchor="middle">{p.month}</text>)}
      <path className="s-band-area" d={band} />
      <path className="ln s-quota" d={line('quota')} />
      <path className="ln s-declared" d={line('declared')} />
      <path className="ln s-weighed" d={line('weighed')} />
      <path className="ln s-dispatched" d={line('dispatched')} />
      <path className="ln s-measured" d={line('measured', true)} />
      {ends.map((e) => <text key={e.k} className="end-label" x={M.l + iw + 8} y={e.y + 4}>{label(e.k)}</text>)}
      {hp && <g className="crosshair"><line x1={x(hover!)} x2={x(hover!)} y1={M.t} y2={M.t + ih} />
        {SERIES.map((k) => <circle key={k} className={`dot s-${k}`} cx={x(hover!)} cy={y(hp[k])} r={4} />)}</g>}
      <rect className="hit" x={M.l} y={M.t} width={iw} height={ih} onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
    </svg>
    {hp && <div className="chart-tip" style={{ left: Math.min(x(hover!) + 12, w - 220), top: 34 }} role="status">
      <strong>{hp.month}{hp.after ? ` · ${t('after_lease_expiry')}` : ''}</strong>
      <span className="tip-head">{t('cumulative')}</span>
      {SERIES.map((k) => <span key={k}><i className={`sw s-${k}`} />{label(k)} <b>{fmtT(hp[k])}{k === 'measured' && hp.sigma ? ` ± ${fmtT(hp.sigma)}` : ''}</b></span>)}
      <span><i className="sw s-quota" />{label('quota')} <b>{fmtT(hp.quota)}</b></span>
    </div>}
  </div>;
}
