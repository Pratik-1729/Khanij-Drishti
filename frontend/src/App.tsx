import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import { api, type AlertProps, type AoiProps, type Kpis, type Layer, type PermitProps } from './api';
import { AlertList, statusQuery, type Filters } from './components/AlertList';
import { ImageryPanel } from './components/ImageryPanel';
import { KpiStrip } from './components/KpiStrip';
import { MapView, type Basemap, type LayerToggles } from './components/MapView';
import { TopBar, type Role } from './components/TopBar';
import { aoiLabel } from './format';
import { useI18n } from './i18n';

export default function App() {
  const { t } = useI18n();
  const [role, setRole] = useState<Role>('officer');
  const [aois, setAois] = useState<FeatureCollection<Polygon, AoiProps> | null>(null);
  const [permits, setPermits] = useState<FeatureCollection<MultiPolygon, PermitProps> | null>(null);
  const [alerts, setAlerts] = useState<FeatureCollection<Point, AlertProps> | null>(null);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingAlerts, setLoadingAlerts] = useState(true);

  const [filters, setFilters] = useState<Filters>({ district: '', status: '', outsideOnly: false });
  const [selectedAlert, setSelectedAlert] = useState<string | null>(null);
  const [selectedAoi, setSelectedAoi] = useState<string | null>(null);
  const [layers, setLayers] = useState<Layer[]>([]);
  const [layerId, setLayerId] = useState('');
  const [basemap, setBasemap] = useState<Basemap>('streets');
  const [toggles, setToggles] = useState<LayerToggles>({ aois: true, permits: true, alerts: true });

  // Static layers once.
  useEffect(() => {
    Promise.all([api.aois(), api.permits()])
      .then(([a, p]) => { setAois(a); setPermits(p); })
      .catch((e) => setError(String(e)));
  }, []);

  // Alerts and KPIs follow the filters.
  useEffect(() => {
    setLoadingAlerts(true);
    const district = filters.district || undefined;
    Promise.all([
      api.alerts({ district, status: filters.status ? statusQuery(filters.status) : undefined,
                   outside_permit: filters.outsideOnly || undefined, aoi: selectedAoi ?? undefined }),
      api.kpis(district),
    ])
      .then(([a, k]) => { setAlerts(a); setKpis(k); setError(null); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoadingAlerts(false));
  }, [filters, selectedAoi]);

  // Imagery list for the chosen area; default to the clearest recent Sentinel-2 true-colour scene.
  useEffect(() => {
    setLayers([]); setLayerId('');
    if (!selectedAoi) return;
    api.layers(selectedAoi).then((ls) => {
      const sorted = [...ls].sort((a, b) => (a.acq_date ?? '').localeCompare(b.acq_date ?? ''));
      setLayers(sorted);
      const s2 = sorted.filter((l) => l.kind === 's2_truecolor' && (l.cloud_pct ?? 0) < 20);
      setLayerId(s2.at(-1)?.layer_id ?? sorted.at(-1)?.layer_id ?? '');
    }).catch(() => setLayers([]));
  }, [selectedAoi]);

  const districts = useMemo(() => {
    const s = new Set<string>();
    aois?.features.forEach((f) => s.add(f.properties.district));
    alerts?.features.forEach((f) => s.add(f.properties.district));
    return [...s].sort();
  }, [aois, alerts]);

  const selectAlert = (id: string) => setSelectedAlert((cur) => (cur === id ? null : id));
  const imagery = layers.find((l) => l.layer_id === layerId) ?? null;

  return (
    <div className="app">
      <TopBar role={role} onRole={setRole} />
      {error && <div className="error">{t('api_error')} <small>({error})</small></div>}
      <div className="body">
        <aside className="side">
          <KpiStrip kpis={kpis} />
          <div className="aoi-chips">
            <button className={selectedAoi === null ? 'chip active' : 'chip'} onClick={() => setSelectedAoi(null)}>
              {t('all_areas')}
            </button>
            {aois?.features.map(({ properties: a }) => (
              <button key={a.aoi_id} className={selectedAoi === a.aoi_id ? 'chip active' : 'chip'}
                      title={`${a.state} · ${a.commodity}`} onClick={() => setSelectedAoi(a.aoi_id)}>
                {aoiLabel(a.aoi_id)} <span className="chip-n">{a.alert_count}</span>
              </button>
            ))}
          </div>
          <AlertList alerts={alerts?.features ?? []} districts={districts} filters={filters} onFilters={setFilters}
                     selectedId={selectedAlert} onSelect={selectAlert} loading={loadingAlerts} />
        </aside>
        <main className="map-wrap">
          <MapView aois={aois} permits={permits} alerts={alerts} imagery={imagery} basemap={basemap} toggles={toggles}
                   selectedAlertId={selectedAlert} selectedAoi={selectedAoi}
                   onSelectAlert={selectAlert} onSelectAoi={setSelectedAoi} />
          <ImageryPanel aoi={selectedAoi} layers={layers} selected={layerId} onSelect={setLayerId}
                        basemap={basemap} onBasemap={setBasemap} toggles={toggles} onToggles={setToggles} />
          {imagery?.bounds_approx && <div className="map-note">Image position approximate (AOI box)</div>}
          <div className="legend">
            <span><i style={{ background: '#f59e0b' }} />{t('status_review')}</span>
            <span><i style={{ background: '#dc2626' }} />{t('status_pending')}</span>
            <span><i style={{ background: '#16a34a' }} />{t('status_issued')}</span>
            <span><i className="sq" />{t('layer_permits')} <em className="tag sim">{t('simulated')}</em></span>
          </div>
        </main>
      </div>
    </div>
  );
}
