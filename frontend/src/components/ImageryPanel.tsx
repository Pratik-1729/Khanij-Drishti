import { Layers3, X } from 'lucide-react';
import type { Layer } from '../api';
import { useI18n } from '../i18n';
import { Dialog } from './ui/Dialog';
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
    <Dialog.Root>
      <Dialog.Trigger className="map-layers-trigger" aria-label={t('map_layers')} title={t('map_layers')}>
        <Layers3 size={16} /><span>{t('map_layers')}</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-dialog-overlay" />
        <Dialog.Content className="ui-dialog-content map-layers-dialog">
          <div className="ui-dialog-header">
            <div><Dialog.Title className="ui-dialog-title">{t('map_layers')}</Dialog.Title>
              <Dialog.Description className="ui-dialog-description">{t('map_layer_dialog_description')}</Dialog.Description></div>
            <Dialog.Close className="ui-dialog-close" aria-label={t('close')}><X size={17} /></Dialog.Close>
          </div>
          <section className="dialog-section">
            <h3>{t('basemap')}</h3>
            <fieldset className="basemap-picker">
              <legend className="visually-hidden">{t('basemap')}</legend>
              {(['theme', 'satellite'] as Basemap[]).map((base) => (
                <label key={base} className={`basemap-option ${p.basemap === base ? 'selected' : ''}`}>
                  <input type="radio" name="basemap" checked={p.basemap === base} onChange={() => p.onBasemap(base)} />
                  <span className={`basemap-preview ${base}`} aria-hidden="true"><i /></span>
                  <span>{t(base === 'theme' ? 'basemap_terrain' : 'basemap_satellite')}</span>
                </label>
              ))}
            </fieldset>
            <p className="map-theme-note">{t('basemap_terrain_note')}</p>
          </section>
          <section className="dialog-section">
            <h3>{t('layers')}</h3>
            <div className="layer-switches">
              {(['aois', 'permits', 'alerts'] as (keyof LayerToggles)[]).map((key) => (
                <label key={key} className="layer-switch-row">
                  <span>{t(key === 'aois' ? 'layer_aois' : key === 'permits' ? 'layer_permits' : 'layer_alerts')}</span>
                  <Switch checked={p.toggles[key]} onCheckedChange={(checked) => p.onToggles({ ...p.toggles, [key]: checked })}
                    aria-label={t(key === 'aois' ? 'layer_aois' : key === 'permits' ? 'layer_permits' : 'layer_alerts')} />
                </label>
              ))}
            </div>
          </section>
          <section className="dialog-section">
            <h3>{t('imagery')}</h3>
            {!p.aoi ? <span className="muted">{t('pick_area_for_imagery')}</span> : (
              <select className="dialog-select" aria-label={t('imagery')} value={p.selected} onChange={(e) => p.onSelect(e.target.value)}>
                <option value="">{t('no_imagery')}</option>
                {p.layers.map((layer) => {
                  const cloud = layer.cloud_pct;
                  return <option key={layer.layer_id} value={layer.layer_id}>
                    {layer.acq_date} · {layer.title}{cloud == null ? '' : ` · ${cloud}% ${t('cloud')}`}{cloud != null && cloud >= 50 ? ' ☁' : ''}
                  </option>;
                })}
              </select>
            )}
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
