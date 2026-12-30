import {
  Check,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Layers,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CustomLayerPreviewResult,
  CustomLayerRecord,
} from '../types/api';

interface CustomLayersPanelProps {
  authToken: string;
  onAuthExpired: () => Promise<void>;
  onLayersChanged: () => void;
}

const FORMAT_LABELS: Record<string, string> = {
  geojson: 'GeoJSON',
  'shapefile-zip': 'Shapefile ZIP',
  csv: 'CSV',
  gpx: 'GPX',
  kml: 'KML',
};

const COLOR_PRESETS = [
  '#2563EB',
  '#0D9488',
  '#D97706',
  '#DC2626',
  '#7C3AED',
  '#059669',
  '#0F172A',
];

export function CustomLayersPanel({
  authToken,
  onAuthExpired,
  onLayersChanged,
}: CustomLayersPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [layers, setLayers] = useState<CustomLayerRecord[]>([]);
  const [storageBackend, setStorageBackend] = useState<'postgis' | 'disk'>('disk');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Import state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CustomLayerPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [layerName, setLayerName] = useState('');
  const [layerDesc, setLayerDesc] = useState('');
  const [layerColor, setLayerColor] = useState('#2563EB');
  const [layerOpacity, setLayerOpacity] = useState(0.72);
  const [layerLineWidth, setLayerLineWidth] = useState(2.5);
  const [layerPointRadius, setLayerPointRadius] = useState(6);
  const [latColumn, setLatColumn] = useState('');
  const [lonColumn, setLonColumn] = useState('');
  const [nameColumn, setNameColumn] = useState('');

  // Edit & Delete confirmation state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('#2563EB');
  const [editOpacity, setEditOpacity] = useState(0.72);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${authToken}`,
    }),
    [authToken],
  );

  const loadLayers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/custom-layers', { headers: authHeaders() });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as {
        layers?: CustomLayerRecord[];
        storageBackend?: 'postgis' | 'disk';
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || 'Gagal memuat daftar custom layer.');
      setLayers(Array.isArray(json.layers) ? json.layers : []);
      setStorageBackend(json.storageBackend === 'postgis' ? 'postgis' : 'disk');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authHeaders, onAuthExpired]);

  useEffect(() => {
    void loadLayers();
  }, [loadLayers]);

  const requestPreview = useCallback(
    async (
      file: File,
      overrides?: { latCol?: string; lonCol?: string; nameCol?: string },
    ) => {
      setPreviewLoading(true);
      setErrorMsg(null);
      setSuccessMsg(null);
      try {
        const fd = new FormData();
        fd.append('file', file);
        if (overrides?.latCol) fd.append('latColumn', overrides.latCol);
        if (overrides?.lonCol) fd.append('lonColumn', overrides.lonCol);
        if (overrides?.nameCol) fd.append('nameColumn', overrides.nameCol);

        const res = await fetch('/api/custom-layers/preview', {
          method: 'POST',
          headers: authHeaders(),
          body: fd,
        });
        if (res.status === 401) {
          await onAuthExpired();
          return;
        }
        const json = (await res.json()) as {
          preview?: CustomLayerPreviewResult;
          error?: string;
        };
        if (!res.ok || !json.preview) {
          throw new Error(json.error || 'Gagal mempratinjau file spasial.');
        }
        setPreview(json.preview);
        setLayerName(json.preview.suggestedName);
        if (json.preview.detectedLatColumn) setLatColumn(json.preview.detectedLatColumn);
        if (json.preview.detectedLonColumn) setLonColumn(json.preview.detectedLonColumn);
        if (json.preview.detectedNameColumn) setNameColumn(json.preview.detectedNameColumn);
      } catch (err) {
        setPreview(null);
        setErrorMsg((err as Error).message);
      } finally {
        setPreviewLoading(false);
      }
    },
    [authHeaders, onAuthExpired],
  );

  const handleFileChange = (file: File | null) => {
    setSelectedFile(file);
    setPreview(null);
    setLatColumn('');
    setLonColumn('');
    setNameColumn('');
    setLayerDesc('');
    if (file) {
      void requestPreview(file);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !preview) return;
    setImporting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('name', layerName.trim() || preview.suggestedName);
      if (layerDesc.trim()) fd.append('description', layerDesc.trim());
      fd.append('color', layerColor);
      fd.append('opacity', String(layerOpacity));
      fd.append('lineWidth', String(layerLineWidth));
      fd.append('pointRadius', String(layerPointRadius));
      if (preview.format === 'csv') {
        if (latColumn) fd.append('latColumn', latColumn);
        if (lonColumn) fd.append('lonColumn', lonColumn);
        if (nameColumn) fd.append('nameColumn', nameColumn);
      }

      const res = await fetch('/api/custom-layers/import', {
        method: 'POST',
        headers: authHeaders(),
        body: fd,
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      const json = (await res.json()) as {
        layer?: CustomLayerRecord;
        skippedCount?: number;
        error?: string;
      };
      if (!res.ok || !json.layer) {
        throw new Error(json.error || 'Gagal mengimpor custom layer.');
      }

      setSuccessMsg(
        `Layer "${json.layer.name}" (${json.layer.featureCount.toLocaleString('id-ID')} fitur) berhasil disimpan${
          json.skippedCount ? ` · ${json.skippedCount} baris dilewati` : ''
        }.`,
      );
      setSelectedFile(null);
      setPreview(null);
      setLayerName('');
      setLayerDesc('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadLayers();
      onLayersChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const handleToggleVisible = async (layer: CustomLayerRecord) => {
    setBusyId(layer.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/custom-layers/${encodeURIComponent(layer.id)}`, {
        method: 'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: !layer.visible }),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) throw new Error('Gagal memperbarui visibilitas layer.');
      await loadLayers();
      onLayersChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveEdit = async (id: string) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/custom-layers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName.trim(),
          color: editColor,
          opacity: editOpacity,
        }),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) throw new Error('Gagal menyimpan perubahan layer.');
      setEditingId(null);
      await loadLayers();
      onLayersChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/custom-layers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (res.status === 401) {
        await onAuthExpired();
        return;
      }
      if (!res.ok) throw new Error('Gagal menghapus custom layer.');
      setConfirmDeleteId(null);
      setSuccessMsg('Custom layer berhasil dihapus.');
      await loadLayers();
      onLayersChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleExport = async (layer: CustomLayerRecord) => {
    try {
      const res = await fetch(`/api/custom-layers/${encodeURIComponent(layer.id)}/export`, {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error('Gagal mengekspor GeoJSON.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${layer.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'layer'}.geojson`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-blue-600" />
            <span>Impor Custom Layer Spasial</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Mendukung GeoJSON, Shapefile ZIP (.shp), CSV (lat/lon), GPX, dan KML · Penyimpanan:{' '}
            <strong className="text-slate-700">
              {storageBackend === 'postgis' ? 'PostGIS (ST_GeomFromGeoJSON)' : 'Fallback Disk Lokal'}
            </strong>
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="px-3 py-2 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {/* Multi-format File Importer */}
      <form
        onSubmit={handleImportSubmit}
        className="border border-slate-200 rounded-lg p-4 bg-slate-50/60 space-y-3"
      >
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">
            Pilih File Spasial (maks. 25 MB)
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept=".geojson,.json,.zip,.csv,.gpx,.kml"
            onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-700 hover:file:bg-slate-50 border border-slate-300 rounded-md p-1 bg-white cursor-pointer"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Format: <code>.geojson</code>, <code>.json</code>, <code>.zip</code> (Shapefile),{' '}
            <code>.csv</code>, <code>.gpx</code>, <code>.kml</code>
          </p>
        </div>

        {previewLoading && (
          <div className="text-xs text-blue-700 font-medium">
            Memvalidasi geometri &amp; membaca pratinjau file...
          </div>
        )}

        {preview && (
          <div className="space-y-3 pt-2 border-t border-slate-200">
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="bg-white border border-slate-200 rounded p-2">
                <div className="text-[11px] text-slate-500">Format</div>
                <div className="font-semibold text-slate-900">
                  {FORMAT_LABELS[preview.format] ?? preview.format}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded p-2">
                <div className="text-[11px] text-slate-500">Geometri</div>
                <div className="font-semibold text-slate-900">{preview.geometryType}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded p-2">
                <div className="text-[11px] text-slate-500">Fitur Valid</div>
                <div className="font-semibold font-mono tabular-nums text-emerald-700">
                  {preview.validCount.toLocaleString('id-ID')}
                  {preview.skippedCount > 0 ? ` (${preview.skippedCount} skip)` : ''}
                </div>
              </div>
            </div>

            {preview.format === 'csv' && preview.csvColumns && preview.csvColumns.length > 0 && (
              <div className="grid grid-cols-3 gap-2 bg-white border border-slate-200 rounded p-2.5">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Kolom Latitude</label>
                  <select
                    value={latColumn}
                    onChange={(e) => {
                      const v = e.target.value;
                      setLatColumn(v);
                      if (selectedFile) {
                        void requestPreview(selectedFile, {
                          latCol: v,
                          lonCol: lonColumn,
                          nameCol: nameColumn,
                        });
                      }
                    }}
                    className="w-full text-xs border border-slate-300 rounded px-1.5 py-1 bg-white"
                  >
                    {preview.csvColumns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Kolom Longitude</label>
                  <select
                    value={lonColumn}
                    onChange={(e) => {
                      const v = e.target.value;
                      setLonColumn(v);
                      if (selectedFile) {
                        void requestPreview(selectedFile, {
                          latCol: latColumn,
                          lonCol: v,
                          nameCol: nameColumn,
                        });
                      }
                    }}
                    className="w-full text-xs border border-slate-300 rounded px-1.5 py-1 bg-white"
                  >
                    {preview.csvColumns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Kolom Label</label>
                  <select
                    value={nameColumn}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNameColumn(v);
                      if (selectedFile) {
                        void requestPreview(selectedFile, {
                          latCol: latColumn,
                          lonCol: lonColumn,
                          nameCol: v,
                        });
                      }
                    }}
                    className="w-full text-xs border border-slate-300 rounded px-1.5 py-1 bg-white"
                  >
                    <option value="">(Otomatis)</option>
                    {preview.csvColumns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Nama Layer
                </label>
                <input
                  type="text"
                  required
                  value={layerName}
                  onChange={(e) => setLayerName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Deskripsi (Opsional)
                </label>
                <input
                  type="text"
                  value={layerDesc}
                  onChange={(e) => setLayerDesc(e.target.value)}
                  placeholder="Catatan sumber data..."
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-center">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">Warna</label>
                <div className="flex items-center gap-1">
                  {COLOR_PRESETS.slice(0, 5).map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setLayerColor(hex)}
                      className={`w-5 h-5 rounded-sm border cursor-pointer ${
                        layerColor === hex ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-300'
                      }`}
                      style={{ backgroundColor: hex }}
                      aria-label={`Pilih warna ${hex}`}
                    />
                  ))}
                  <input
                    type="color"
                    value={layerColor}
                    onChange={(e) => setLayerColor(e.target.value)}
                    className="w-6 h-5 p-0 border border-slate-300 rounded cursor-pointer"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1 font-mono">
                  Opasitas {Math.round(layerOpacity * 100)}%
                </label>
                <input
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={layerOpacity}
                  onChange={(e) => setLayerOpacity(Number(e.target.value))}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1 font-mono">
                  Garis {layerLineWidth}px
                </label>
                <input
                  type="range"
                  min={1}
                  max={8}
                  step={0.5}
                  value={layerLineWidth}
                  onChange={(e) => setLayerLineWidth(Number(e.target.value))}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1 font-mono">
                  Titik {layerPointRadius}px
                </label>
                <input
                  type="range"
                  min={3}
                  max={14}
                  step={1}
                  value={layerPointRadius}
                  onChange={(e) => setLayerPointRadius(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            </div>

            {preview.propertyKeys.length > 0 && (
              <div className="text-[11px] text-slate-500">
                Atribut terdeteksi:{' '}
                <span className="font-mono text-slate-700">
                  {preview.propertyKeys.slice(0, 10).join(', ')}
                  {preview.propertyKeys.length > 10 ? ` (+${preview.propertyKeys.length - 10})` : ''}
                </span>
              </div>
            )}

            <button
              type="submit"
              disabled={importing}
              className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>
                {importing
                  ? 'Menyimpan ke Database...'
                  : `Simpan Layer (${preview.validCount.toLocaleString('id-ID')} fitur)`}
              </span>
            </button>
          </div>
        )}
      </form>

      {/* Saved Layers List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
          <span>Layer Tersimpan ({layers.length})</span>
        </div>

        {loading ? (
          <div className="text-xs text-slate-500 py-4 text-center">Memuat custom layer...</div>
        ) : layers.length === 0 ? (
          <div className="border border-dashed border-slate-300 rounded-lg p-6 text-center text-xs text-slate-500">
            Belum ada custom layer. Unggah file GeoJSON, Shapefile ZIP, CSV, GPX, atau KML di atas.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white overflow-hidden">
            {layers.map((layer) => {
              const isEditing = editingId === layer.id;
              const isConfirmDelete = confirmDeleteId === layer.id;
              return (
                <div key={layer.id} className="p-3 space-y-2 hover:bg-slate-50/70">
                  {isEditing ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                      />
                      <div className="flex items-center gap-3">
                        <input
                          type="color"
                          value={editColor}
                          onChange={(e) => setEditColor(e.target.value)}
                          className="w-7 h-6 border border-slate-300 rounded cursor-pointer"
                        />
                        <input
                          type="range"
                          min={0.15}
                          max={1}
                          step={0.05}
                          value={editOpacity}
                          onChange={(e) => setEditOpacity(Number(e.target.value))}
                          className="flex-1"
                        />
                        <span className="text-[11px] font-mono text-slate-600 w-9">
                          {Math.round(editOpacity * 100)}%
                        </span>
                        <button
                          type="button"
                          disabled={busyId === layer.id}
                          onClick={() => void handleSaveEdit(layer.id)}
                          className="p-1 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                          title="Simpan"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="p-1 text-slate-500 hover:bg-slate-100 rounded cursor-pointer"
                          title="Batal"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-3 h-3 rounded-sm border border-slate-300 shrink-0"
                            style={{ backgroundColor: layer.color, opacity: layer.opacity }}
                          />
                          <span className="text-xs font-semibold text-slate-900 truncate">
                            {layer.name}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                          {FORMAT_LABELS[layer.sourceFormat] ?? layer.sourceFormat} ·{' '}
                          {layer.geometryType} · {layer.featureCount.toLocaleString('id-ID')} fitur
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busyId === layer.id}
                          onClick={() => void handleToggleVisible(layer)}
                          title={layer.visible ? 'Sembunyikan di peta' : 'Tampilkan di peta'}
                          className={`p-1.5 rounded cursor-pointer ${
                            layer.visible
                              ? 'text-blue-700 bg-blue-50 hover:bg-blue-100'
                              : 'text-slate-400 hover:bg-slate-100'
                          }`}
                        >
                          {layer.visible ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(layer.id);
                            setEditName(layer.name);
                            setEditColor(layer.color);
                            setEditOpacity(layer.opacity);
                          }}
                          title="Ubah nama/gaya"
                          className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExport(layer)}
                          title="Ekspor GeoJSON"
                          className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        {isConfirmDelete ? (
                          <div className="inline-flex items-center gap-1 pl-1">
                            <button
                              type="button"
                              disabled={busyId === layer.id}
                              onClick={() => void handleDelete(layer.id)}
                              className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                            >
                              Hapus
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-1.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(layer.id)}
                            title="Hapus layer"
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
