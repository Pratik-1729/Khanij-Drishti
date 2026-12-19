import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import { api, type AlertProps, type AoiProps, type Kpis, type Layer, type PermitProps } from '../api';
import { AlertList, statusQuery, type Filters } from './AlertList';
import { ImageryPanel } from './ImageryPanel';
import { KpiStrip } from './KpiStrip';
import { MapView, type Basemap, type LayerToggles } from './MapView';
import { aoiLabel } from '../format';
import { useI18n } from '../i18n';

export default function OperationsDashboard() {
  const { t } = useI18n();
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

  useEffect(() => {
    Promise.all([api.aois(), api.permits()])
      .then(([a, p]) => { setAois(a); setPermits(p); })
      .catch((e) => setError(String(e)));
  }, []);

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

  useEffect(() => {
    setLayers([]);
    setLayerId('');
    if (!selectedAoi) return;
    api.layers(selectedAoi).then((items) => {
      const sorted = [...items].sort((a, b) => (a.acq_date ?? '').localeCompare(b.acq_date ?? ''));
      setLayers(sorted);
      const clearS2 = sorted.filter((layer) => layer.kind === 's2_truecolor' && (layer.cloud_pct ?? 0) < 20);
      setLayerId(clearS2.at(-1)?.layer_id ?? sorted.at(-1)?.layer_id ?? '');
    }).catch(() => setLayers([]));
  }, [selectedAoi]);

  const districts = useMemo(() => {
    const found = new Set<string>();
    aois?.features.forEach((feature) => found.add(feature.properties.district));
    alerts?.features.forEach((feature) => found.add(feature.properties.district));
    return [...found].sort();
  }, [aois, alerts]);
  const selectAlert = (id: string) => setSelectedAlert((current) => current === id ? null : id);
  const imagery = layers.find((layer) => layer.layer_id === layerId) ?? null;

  return <>
    {error && <div className="error">{t('api_error')} <small>({error})</small></div>}
    <div className="body">
      <aside className="side">
        <KpiStrip kpis={kpis} />
        <div className="aoi-chips">
          <button className={selectedAoi === null ? 'chip active' : 'chip'} onClick={() => setSelectedAoi(null)}>
            {t('all_areas')}
          </button>
          {aois?.features.map(({ properties: area }) => (
            <button key={area.aoi_id} className={selectedAoi === area.aoi_id ? 'chip active' : 'chip'}
              title={`${area.state} · ${area.commodity}`} onClick={() => setSelectedAoi(area.aoi_id)}>
              {aoiLabel(area.aoi_id)} <span className="chip-n">{area.alert_count}</span>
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
  </>;
}
