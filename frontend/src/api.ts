// Thin typed client for the KhanijDrishti API (see DATA_CONTRACT.md section 6).
import type { Feature, FeatureCollection, Point, Polygon, MultiPolygon } from 'geojson';

const BASE = import.meta.env.VITE_API_BASE ?? '/api';

async function send<T>(method: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try { const j = await res.json(); if (j?.detail) detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail); } catch { /* not JSON */ }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

async function get<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const url = `${BASE}${path}${qs.toString() ? `?${qs}` : ''}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`);
  return res.json() as Promise<T>;
}

export const fileUrl = (url: string) => `${BASE}${url}`;

export interface AoiProps {
  aoi_id: string; state: string; district: string; commodity: string;
  alert_count: number; penalty_inr: number;
}
export interface AlertProps {
  alert_id: string; permit_id: string | null; aoi_id: string; district: string; state: string; mineral: string;
  measured_volume_m3: number; measured_unc_m3_1sigma: number; declared_etp_volume_m3: number;
  excess_volume_m3: number; excess_brass: number | null; penalty_estimate_inr: number | null;
  night_detections: number; monsoon_detections: number; outside_permit_detections: number;
  activity_detected: string; notice_issued: string | null; status: string; source: string; simulated: boolean;
}
export interface PermitProps {
  permit_id: string; aoi_id: string; district: string; mineral: string; permit_type: string; lessee: string;
  permitted_qty_brass: number | null; valid_from: string; valid_to: string; simulated: boolean;
}
export interface Layer {
  layer_id: string; aoi_id: string; kind: string; acq_date: string | null; cloud_pct: number | null; title: string; url: string;
  overlay: boolean; bounds: [number, number, number, number] | null; bounds_approx: boolean; simulated: boolean;
}
export interface Kpis {
  alerts_total: number; alerts_verified: number; notices_issued: number; penalty_inr: number;
  excess_volume_m3: number; median_days_activity_to_notice: number | null; verified_share: number | null;
  mss_triggers: number; mss_inspected_share: number; simulated: boolean;
}

export interface AlertFilters { district?: string; status?: string; outside_permit?: boolean; aoi?: string }

export const api = {
  aois: () => get<FeatureCollection<Polygon, AoiProps>>('/aois'),
  alerts: (f: AlertFilters = {}) => get<FeatureCollection<Point, AlertProps>>('/alerts', { ...f }),
  permits: () => get<FeatureCollection<MultiPolygon, PermitProps>>('/permits'),
  layers: (aoi: string) => get<Layer[]>('/layers', { aoi, overlay: true }),
  kpis: (district?: string) => get<Kpis>('/kpis', { district }),
};

// ---- Major-mineral leases, lease audit and change review (DATA_CONTRACT sections 8-10)
export interface LeaseProps {
  lease_id: string; aoi_id: string; district: string; mineral: string; lessee: string; valid_from: string; valid_to: string;
  area_ha: number; planted_scenario: string; audit_buffer_m: number; simulated: boolean;
  approved_annual_quota_t?: number;
}
export interface AuditCandidate {
  candidate_id: string; inside_m2: number; outside_m2: number; change_score: number | null; review_status: string;
  centroid: Point;
}
export interface AuditRow {
  lease_id: string; aoi_id: string; district: string; mineral: string; lessee: string; valid_from: string; valid_to: string;
  planted_scenario: string; simulated: boolean; buffer_m: number; lease_area_ha: number; job_id: string | null;
  before_date: string | null; after_date: string | null; inside_change_m2: number; outside_change_m2: number;
  candidates: AuditCandidate[]; rank: number; flags: string[];
}
export interface AuditResult {
  runs: { job_id: string; aoi_id: string; before_date: string; after_date: string; method: string }[];
  lease_count: number; flagged_count: number; leases: AuditRow[]; disclaimer: string;
}
export interface CandidateProps {
  job_id: string; candidate_id: string; area_m2: number; change_score: number | null; mean_dbsi: number | null;
  mean_dndvi: number | null; review_status: string; reviewed_by: string | null; reviewed_at: string | null;
  review_note: string | null; inside_m2: number; outside_m2: number; location: 'inside' | 'outside';
}
export interface ChangeRun {
  job_id: string; aoi_id: string; before_date: string; after_date: string; method: string; candidate_count: number;
  overlay: { url: string; bounds_wgs84: [number, number, number, number] | null } | null;
  review_counts: Record<string, number>;
}
export interface RiskFactor { factor: string; value: number; weight: number; points: number; detail: string; sources: string[] }
export interface LeaseRisk {
  lease_id: string; district: string; score: number; level: 'high' | 'medium' | 'low'; quota_state: string;
  factors: RiskFactor[]; halt_recommended: boolean; halt_basis: string[]; rank?: number;
}
export interface LeaseDetail {
  lease: Feature<Polygon | MultiPolygon, LeaseProps>;
  audit_buffer: Feature<Polygon | MultiPolygon, { lease_id: string }>;
}
export interface CaseSummary { case_id: string; lease_id: string; status: string }

export interface ReconMonth {
  month: string; measured_t: number | null; measured_unc_t_1sigma: number | null; dispatched_t: number | null;
  weighed_t: number | null; declared_t: number | null; allowed_t: number; after_expiry: boolean;
  sources: Partial<Record<'measured' | 'dispatched' | 'weighed' | 'declared', string>>;
}
export interface ReconGap { gap: string; formula: string; value_t: number; pct_of_reference: number; threshold_t: number; flagged: boolean; sources: string[] }
export interface ReconCheck { check: string; status: 'pass' | 'fail' | 'warn' | 'no_data'; detail: string; sources: string[] }
export interface Reconciliation {
  lease: { lease_id: string; district: string; mineral: string; lessee: string; valid_from: string; valid_to: string; simulated: boolean };
  period: { start: string; end: string; months: number };
  conversion: { mineral: string; bulk_density_t_m3: number; royalty_inr_per_t: number; placeholder: boolean; note: string };
  quantities: {
    measured_t: { value: number; uncertainty_t_1sigma: number; volume_m3: number; bulk_density_t_m3: number; note: string; sources: string[] };
    dispatched_t: { value: number; passes: number; night_passes: number; sources: string[] };
    weighed_t: { value: number; sources: string[] }; declared_t: { value: number; sources: string[] }; allowed_t: { value: number; sources: string[] };
  };
  monthly: ReconMonth[]; records: Record<string, Record<string, unknown>>;
  gaps: ReconGap[]; quota_state: 'within' | 'approaching' | 'over'; checks: ReconCheck[];
  royalty: { rate_inr_per_t: number; placeholder_rate: boolean; unaccounted_t: number; overweight_t: number; undeclared_t: number;
    royalty_at_risk_inr: number; royalty_at_risk_unc_inr_1sigma: number; royalty_due_on_dispatched_inr: number; royalty_paid_inr: number;
    formula: string; sources: string[] };
  flags: string[]; simulated: boolean; disclaimer: string;
}

export const leaseApi = {
  leases: (f: { district?: string; aoi?: string } = {}) => get<FeatureCollection<Polygon | MultiPolygon, LeaseProps>>('/leases', f),
  lease: (id: string) => get<LeaseDetail>(`/leases/${encodeURIComponent(id)}`),
  audit: (district?: string) => get<AuditResult>('/lease-audit', { district }),
  candidates: (id: string) => get<FeatureCollection<Polygon | MultiPolygon, CandidateProps>>(`/lease-audit/${encodeURIComponent(id)}/candidates`),
  latestRun: (aoi: string) => get<ChangeRun>('/change-runs/latest', { aoi }),
  risk: (district?: string) => get<{ leases: LeaseRisk[] }>('/risk', { district }),
  allLayers: (aoi: string) => get<Layer[]>('/layers', { aoi }),
  review: (jobId: string, candidateId: string, body: { officer: string; decision: 'accept' | 'reject' | 'reset'; note?: string }) =>
    send<{ review_status: string }>('POST', `/change-runs/${jobId}/candidates/${encodeURIComponent(candidateId)}/review`, body),
  reconciliation: (id: string, start?: string, end?: string) => get<Reconciliation>(`/leases/${encodeURIComponent(id)}/reconciliation`, { start, end }),
  openCase: (body: { lease_id: string; officer: string; note?: string }) => send<CaseSummary>('POST', '/cases', body),
};
