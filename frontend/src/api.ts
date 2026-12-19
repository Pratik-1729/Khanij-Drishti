// Thin typed client for the KhanijDrishti API (see DATA_CONTRACT.md section 6).
import type { FeatureCollection, Point, Polygon, MultiPolygon } from 'geojson';

const BASE = import.meta.env.VITE_API_BASE ?? '/api';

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
