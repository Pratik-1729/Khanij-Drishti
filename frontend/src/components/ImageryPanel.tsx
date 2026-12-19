import type { Layer } from '../api';
import { useI18n } from '../i18n';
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
    <div className="map-panel">
      <div className="mp-row">
        <b>{t('basemap')}</b>
        {(['streets', 'satellite'] as Basemap[]).map((b) => (
          <label key={b} className="check">
            <input type="radio" name="basemap" checked={p.basemap === b} onChange={() => p.onBasemap(b)} />
            {t(b === 'streets' ? 'basemap_streets' : 'basemap_satellite')}
          </label>
        ))}
      </div>
      <div className="mp-row">
        {(['aois', 'permits', 'alerts'] as (keyof LayerToggles)[]).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={p.toggles[k]} onChange={(e) => p.onToggles({ ...p.toggles, [k]: e.target.checked })} />
            {t(k === 'aois' ? 'layer_aois' : k === 'permits' ? 'layer_permits' : 'layer_alerts')}
          </label>
        ))}
      </div>
      <div className="mp-row col">
        <b>{t('imagery')}</b>
        {!p.aoi ? (
          <span className="muted">{t('pick_area_for_imagery')}</span>
        ) : (
          <select value={p.selected} onChange={(e) => p.onSelect(e.target.value)}>
            <option value="">{t('no_imagery')}</option>
            {p.layers.map((l) => {
              const cc = l.cloud_pct;
              return (
                <option key={l.layer_id} value={l.layer_id}>
                  {l.acq_date} · {l.title}{cc == null ? '' : ` · ${cc}% ${t('cloud')}`}{cc != null && cc >= 50 ? ' ☁' : ''}
                </option>
              );
            })}
          </select>
        )}
      </div>
    </div>
  );
}
