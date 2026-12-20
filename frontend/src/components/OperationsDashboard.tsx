import { useEffect, useMemo, useState } from 'react';
import { Info, MapPinned, RadioTower } from 'lucide-react';
import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';
import { api, type AlertProps, type AoiProps, type Kpis, type Layer, type PermitProps } from '../api';
import { AlertList, statusQuery, type Filters } from './AlertList';
import { ImageryPanel } from './ImageryPanel';
import { KpiStrip } from './KpiStrip';
import { MapView, type Basemap, type LayerToggles } from './MapView';
import { aoiLabel } from '../format';
import { useI18n } from '../i18n';

export default function OperationsDashboard({ search = '', theme }: { search?: string; theme: 'light' | 'dark' }) {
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
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  const [toggles, setToggles] = useState<LayerToggles>({ aois: true, permits: true, alerts: true });
  const [mapError, setMapError] = useState<string | null>(null);
  const [mapRevision, setMapRevision] = useState(0);

  useEffect(() => {
    Promise.all([api.aois(), api.permits()])
      .then(([a, p]) => { setAois(a); setPermits(p); })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    let current = true;
    setLoadingAlerts(true);
    setAlerts(null);
    setError(null);
    const district = filters.district || undefined;
    Promise.all([
      api.alerts({ district, status: filters.status ? statusQuery(filters.status) : undefined,
        outside_permit: filters.outsideOnly || undefined, aoi: selectedAoi ?? undefined }),
      api.kpis(district),
    ])
      .then(([a, k]) => {
        if (!current) return;
        setAlerts(a);
        setKpis(k);
        setSelectedAlert((selected) => selected && a.features.some((item) => item.properties.alert_id === selected) ? selected : null);
        setError(null);
      })
      .catch((e) => { if (current) setError(String(e)); })
      .finally(() => { if (current) setLoadingAlerts(false); });
    return () => { current = false; };
  }, [filters, selectedAoi]);

  useEffect(() => {
    let current = true;
    setLayers([]);
    setLayerId('');
    if (!selectedAoi) return () => { current = false; };
    api.layers(selectedAoi).then((items) => {
      if (!current) return;
      const sorted = [...items].sort((a, b) => (a.acq_date ?? '').localeCompare(b.acq_date ?? ''));
      setLayers(sorted);
      const clearS2 = sorted.filter((layer) => layer.kind === 's2_truecolor' && (layer.cloud_pct ?? 0) < 20);
      setLayerId(clearS2.at(-1)?.layer_id ?? sorted.at(-1)?.layer_id ?? '');
    }).catch(() => { if (current) setLayers([]); });
    return () => { current = false; };
  }, [selectedAoi]);

  const districts = useMemo(() => {
    const found = new Set<string>();
    aois?.features.forEach((feature) => found.add(feature.properties.district));
    alerts?.features.forEach((feature) => found.add(feature.properties.district));
    return [...found].sort();
  }, [aois, alerts]);
  const visibleAlerts = useMemo(() => {
    if (!alerts || !search.trim()) return alerts;
    const query = search.trim().toLocaleLowerCase();
    return { ...alerts, features: alerts.features.filter(({ properties: item }) =>
      [item.alert_id, item.district, item.aoi_id, item.permit_id, item.mineral, item.status]
        .some((value) => String(value ?? '').toLocaleLowerCase().includes(query))) };
  }, [alerts, search]);

  const selectAlert = (id: string) => {
    setSelectedAlert((current) => current === id ? null : id);
    const alert = alerts?.features.find((feature) => feature.properties.alert_id === id);
    if (alert) setSelectedAoi(alert.properties.aoi_id);
  };
  const imagery = layers.find((layer) => layer.layer_id === layerId) ?? null;

  const areaLabel = selectedAoi ? aoiLabel(selectedAoi) : t('all_sites');

  return <section className="overview-page">
    {error && <div className="error" role="alert"><Info size={16} />{t('api_error')} <small>({error})</small></div>}
    <header className="overview-heading">
      <div>
        <div className="eyebrow">{t('jurisdiction')} · {filters.district || t('maharashtra')}</div>
        <h1>{t('overview_title')}</h1>
        <p>{t('overview_description')}</p>
      </div>
      <div className="overview-heading-meta">
        <span className="feed-status"><RadioTower size={15} />{t('no_live_feed')}</span>
        <span className="overview-scope"><MapPinned size={15} />{areaLabel}</span>
      </div>
    </header>
    <KpiStrip kpis={kpis} />
    <div className="sample-notice" role="note">
      <Info size={17} aria-hidden="true" />
      <span>{t('sample_context')}</span>
      <strong>{t('sample_data')}</strong>
    </div>
    <div className="body">
      <aside className="side" aria-label={t('alerts_for_review')}>
        <div className="area-filter">
          <div className="area-filter-title"><span>{t('selected_site')}</span><MapPinned size={16} /></div>
          <label htmlFor="aoi-select" className="visually-hidden">{t('all_areas')}</label>
          <select id="aoi-select" value={selectedAoi ?? ''} onChange={(e) => setSelectedAoi(e.target.value || null)}>
            <option value="">{t('all_areas')} · {aois?.features.length ?? 0}</option>
            {aois?.features.map(({ properties: area }) => (
              <option key={area.aoi_id} value={area.aoi_id}>
                {aoiLabel(area.aoi_id)} · {area.alert_count} {t('alerts').toLowerCase()}
              </option>
            ))}
          </select>
          <span className="area-filter-hint">{t('filter_map_hint')}</span>
        </div>
        <AlertList alerts={visibleAlerts?.features ?? []} districts={districts} filters={filters} onFilters={setFilters}
          selectedId={selectedAlert} onSelect={selectAlert} loading={loadingAlerts} />
      </aside>
      <main className="map-wrap" aria-label={t('monitoring_map')}>
        <MapView key={mapRevision} aois={aois} permits={permits} alerts={visibleAlerts} imagery={imagery} basemap={basemap} onBasemapChange={setBasemap} theme={theme} toggles={toggles}
          selectedAlertId={selectedAlert} selectedAoi={selectedAoi}
          onSelectAlert={selectAlert} onSelectAoi={setSelectedAoi} onMapError={setMapError} />
        <ImageryPanel aoi={selectedAoi} layers={layers} selected={layerId} onSelect={setLayerId}
          basemap={basemap} onBasemap={setBasemap} toggles={toggles} onToggles={setToggles} />
        {mapError && <div className="map-status" role="alert">
          <span><b>{t('basemap_issue')}</b> {mapError}</span>
          <button type="button" onClick={() => { setMapError(null); setMapRevision((n) => n + 1); }}>{t('retry_map')}</button>
        </div>}
        {imagery?.bounds_approx && <div className="map-note">{t('approx_image_bounds')}</div>}
        <div className="legend" aria-label={t('map_legend')}>
          <span><i style={{ background: '#b87912' }} />{t('status_review')}</span>
          <span><i style={{ background: '#c74646' }} />{t('status_pending')}</span>
          <span><i style={{ background: '#22866b' }} />{t('status_issued')}</span>
          <span><i className="sq" />{t('layer_permits')} <em className="tag sim">{t('simulated')}</em></span>
        </div>
      </main>
    </div>
  </section>;
}
