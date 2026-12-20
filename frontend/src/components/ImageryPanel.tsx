import type { Layer } from '../api';
import { useI18n } from '../i18n';
import { Switch } from './ui/Switch';
import type { Basemap, LayerToggles } from './MapView';

interface Props {
  aoi: string | null;
  layers: Layer[];
  selected: string;
  onSelect: (layerId: string) => void;
  basemap: Basemap;
  onBasemap: (b: Basemap) => void;
  toggles: LayerToggles;
  onToggles: (t: LayerToggles) => void;
}

export function ImageryPanel(p: Props) {
  const { t } = useI18n();
  return (
    <section className="map-panel" aria-label={t('map_layers')}>
      <div className="map-panel-heading"><b>{t('map_layers')}</b><span>{t('basemap')}</span></div>
      <fieldset className="basemap-picker">
        <legend className="visually-hidden">{t('basemap')}</legend>
        {(['theme', 'satellite'] as Basemap[]).map((base) => (
          <label key={base} className={`basemap-option ${p.basemap === base ? 'selected' : ''}`}>
            <input type="radio" name="basemap" checked={p.basemap === base} onChange={() => p.onBasemap(base)} />
            <span className="basemap-preview" aria-hidden="true"><i /></span>
            <span>{t(base === 'theme' ? 'basemap_theme' : 'basemap_satellite')}</span>
          </label>
        ))}
      </fieldset>
      <p className="map-theme-note">{t('map_theme_follows_app')}</p>
      <div className="layer-switches">
        {(['aois', 'permits', 'alerts'] as (keyof LayerToggles)[]).map((key) => (
          <label key={key} className="layer-switch-row">
            <span>{t(key === 'aois' ? 'layer_aois' : key === 'permits' ? 'layer_permits' : 'layer_alerts')}</span>
            <Switch checked={p.toggles[key]} onCheckedChange={(checked) => p.onToggles({ ...p.toggles, [key]: checked })}
              aria-label={t(key === 'aois' ? 'layer_aois' : key === 'permits' ? 'layer_permits' : 'layer_alerts')} />
          </label>
        ))}
      </div>
      <div className="imagery-select-row">
        <label htmlFor="imagery-layer-select">{t('imagery')}</label>
        {!p.aoi ? <span className="muted">{t('pick_area_for_imagery')}</span> : (
          <select id="imagery-layer-select" value={p.selected} onChange={(e) => p.onSelect(e.target.value)}>
            <option value="">{t('no_imagery')}</option>
            {p.layers.map((layer) => {
              const cloud = layer.cloud_pct;
              return <option key={layer.layer_id} value={layer.layer_id}>
                {layer.acq_date} · {layer.title}{cloud == null ? '' : ` · ${cloud}% ${t('cloud')}`}{cloud != null && cloud >= 50 ? ' ☁' : ''}
              </option>;
            })}
          </select>
        )}
      </div>
    </section>
  );
}
