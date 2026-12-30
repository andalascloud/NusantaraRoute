import {
  DatabaseZap,
  Edit3,
  EyeOff,
  FolderKanban,
  KeyRound,
  Layers,
  MapPin,
  Plus,
  RotateCcw,
  Route,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CustomPoiCategory,
  CustomPoiRecord,
  CustomStreetRecord,
  OsmDatasetMetadata,
  OsmPoiLookupItem,
  OsmStreetLookupItem,
  UserRole,
} from '../types/api';
import { ApiKeysPanel } from './ApiKeysPanel';
import { ApiStatsPanel } from './ApiStatsPanel';
import { CustomLayersPanel } from './CustomLayersPanel';
import { MapCanvas, type MapMarkerInput } from './MapCanvas';
import { UserManagementPanel } from './UserManagementPanel';

interface SpatialEditorViewProps {
  activeDataset: OsmDatasetMetadata | null;
  authToken: string;
  userRole: UserRole;
  currentUserId: string;
  onAuthExpired: () => Promise<void>;
  onOverlayChanged: () => void;
  onCustomLayersChanged?: () => void;
}

type EditorTab = 'pois' | 'categories' | 'streets' | 'layers' | 'apikeys' | 'users';
type KindFilter = 'all' | 'custom' | 'override' | 'hidden';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const HIGHWAY_OPTIONS = [
  'residential',
  'tertiary',
  'secondary',
  'primary',
  'trunk',
  'unclassified',
  'service',
  'living_street',
  'pedestrian',
];

export function SpatialEditorView({
  activeDataset,
  authToken,
  userRole,
  currentUserId,
  onAuthExpired,
  onOverlayChanged,
  onCustomLayersChanged,
}: SpatialEditorViewProps) {
  const isAdmin = userRole === 'admin';
  const [subTab, setSubTab] = useState<EditorTab>('pois');
  const [localLayersVersion, setLocalLayersVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [flushingCache, setFlushingCache] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [categories, setCategories] = useState<CustomPoiCategory[]>([]);
  const [pois, setPois] = useState<CustomPoiRecord[]>([]);
  const [streets, setStreets] = useState<CustomStreetRecord[]>([]);

  const [poiFilter, setPoiFilter] = useState<KindFilter>('all');
  const [poiSearch, setPoiSearch] = useState('');
  const [osmPoiQuery, setOsmPoiQuery] = useState('');
  const [osmPoiResults, setOsmPoiResults] = useState<OsmPoiLookupItem[]>([]);
  const [osmPoiLoading, setOsmPoiLoading] = useState(false);

  const [streetFilter, setStreetFilter] = useState<KindFilter>('all');
  const [streetSearch, setStreetSearch] = useState('');
  const [osmStreetQuery, setOsmStreetQuery] = useState('');
  const [osmStreetResults, setOsmStreetResults] = useState<OsmStreetLookupItem[]>([]);
  const [osmStreetLoading, setOsmStreetLoading] = useState(false);

  const [categorySearch, setCategorySearch] = useState('');
  const [focusCenter, setFocusCenter] = useState<[number, number] | null>(null);

  const defaultCenter: [number, number] = activeDataset?.center ?? [106.827153, -6.175392];

  // POI Form State
  const [showPoiForm, setShowPoiForm] = useState(false);
  const [poiEditingId, setPoiEditingId] = useState<string | null>(null);
  const [poiKind, setPoiKind] = useState<'custom' | 'override'>('custom');
  const [poiTargetOsmType, setPoiTargetOsmType] = useState<'node' | 'way' | null>(null);
  const [poiTargetOsmId, setPoiTargetOsmId] = useState<number | null>(null);
  const [poiName, setPoiName] = useState('');
  const [poiCategoryId, setPoiCategoryId] = useState<number>(570);
  const [poiLon, setPoiLon] = useState<string>(defaultCenter[0].toFixed(6));
  const [poiLat, setPoiLat] = useState<string>(defaultCenter[1].toFixed(6));
  const [poiStreet, setPoiStreet] = useState('');
  const [poiHousenumber, setPoiHousenumber] = useState('');
  const [poiDistrict, setPoiDistrict] = useState('');
  const [poiCity, setPoiCity] = useState('');

  // Category Form State
  const [showCatForm, setShowCatForm] = useState(false);
  const [catEditingId, setCatEditingId] = useState<number | null>(null);
  const [catIdInput, setCatIdInput] = useState('');
  const [catNameInput, setCatNameInput] = useState('');
  const [catGroupInput, setCatGroupInput] = useState('custom');

  // Street Form State
  const [showStreetForm, setShowStreetForm] = useState(false);
  const [streetEditingId, setStreetEditingId] = useState<string | null>(null);
  const [streetKind, setStreetKind] = useState<'custom' | 'override'>('custom');
  const [streetTargetWayId, setStreetTargetWayId] = useState<number | null>(null);
  const [streetTargetOrigName, setStreetTargetOrigName] = useState<string | null>(null);
  const [streetNameInput, setStreetNameInput] = useState('');
  const [streetHighwayInput, setStreetHighwayInput] = useState('residential');
  const [streetLon, setStreetLon] = useState<string>(defaultCenter[0].toFixed(6));
  const [streetLat, setStreetLat] = useState<string>(defaultCenter[1].toFixed(6));
  const [streetDistrict, setStreetDistrict] = useState('');
  const [streetCity, setStreetCity] = useState('');
  const [streetRadiusM, setStreetRadiusM] = useState('2000');

  const authFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const res = await fetch(url, {
        ...init,
        headers: {
          ...(init?.headers ?? {}),
          Authorization: `Bearer ${authToken}`,
        },
      });
      if (res.status === 401) {
        await onAuthExpired();
        throw new Error('Sesi login kedaluwarsa. Silakan masuk kembali.');
      }
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      return json;
    },
    [authToken, onAuthExpired],
  );

  const loadAllOverlayData = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, poiRes, strRes] = await Promise.all([
        authFetch('/api/custom/categories'),
        authFetch('/api/custom/pois'),
        authFetch('/api/custom/streets'),
      ]);
      setCategories(catRes.categories ?? []);
      setPois(poiRes.pois ?? []);
      setStreets(strRes.streets ?? []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    void loadAllOverlayData();
  }, [loadAllOverlayData]);

  useEffect(() => {
    if (!isAdmin && (subTab === 'apikeys' || subTab === 'users')) {
      setSubTab('pois');
    }
  }, [isAdmin, subTab]);

  const activeCategories = useMemo(
    () => categories.filter((c) => !c.isDeleted),
    [categories],
  );

  const uniqueGroupNames = useMemo(() => {
    const s = new Set<string>(['custom']);
    for (const c of categories) {
      s.add(c.groupName);
    }
    return Array.from(s).sort();
  }, [categories]);

  const runOsmLookup = useCallback(
    async (type: 'poi' | 'street', q: string) => {
      if (!authToken) return;
      if (type === 'poi') setOsmPoiLoading(true);
      else setOsmStreetLoading(true);
      setErrorMsg(null);
      try {
        const res = await authFetch(
          `/api/admin/osm-lookup?type=${type}&q=${encodeURIComponent(q)}&limit=25`,
        );
        if (type === 'poi') setOsmPoiResults(res.items ?? []);
        else setOsmStreetResults(res.items ?? []);
      } catch (err) {
        setErrorMsg((err as Error).message);
      } finally {
        if (type === 'poi') setOsmPoiLoading(false);
        else setOsmStreetLoading(false);
      }
    },
    [authToken, authFetch],
  );

  // Sync map click with active form
  const handleMapClick = useCallback(
    (lon: number, lat: number) => {
      if (subTab === 'pois') {
        if (!showPoiForm) {
          setPoiEditingId(null);
          setPoiKind('custom');
          setPoiTargetOsmType(null);
          setPoiTargetOsmId(null);
          setPoiName('');
          setPoiCategoryId(activeCategories[0]?.categoryId ?? 570);
          setPoiStreet('');
          setPoiHousenumber('');
          setPoiDistrict('');
          setPoiCity('');
          setShowPoiForm(true);
        }
        setPoiLon(lon.toFixed(6));
        setPoiLat(lat.toFixed(6));
      } else if (subTab === 'streets') {
        if (!showStreetForm) {
          setStreetEditingId(null);
          setStreetKind('custom');
          setStreetTargetWayId(null);
          setStreetTargetOrigName(null);
          setStreetNameInput('');
          setStreetHighwayInput('residential');
          setStreetDistrict('');
          setStreetCity('');
          setShowStreetForm(true);
        }
        setStreetLon(lon.toFixed(6));
        setStreetLat(lat.toFixed(6));
      }
    },
    [subTab, showPoiForm, showStreetForm, activeCategories],
  );

  // POI handlers
  const openNewPoiForm = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPoiEditingId(null);
    setPoiKind('custom');
    setPoiTargetOsmType(null);
    setPoiTargetOsmId(null);
    setPoiName('');
    setPoiCategoryId(activeCategories[0]?.categoryId ?? 570);
    setPoiLon(defaultCenter[0].toFixed(6));
    setPoiLat(defaultCenter[1].toFixed(6));
    setPoiStreet('');
    setPoiHousenumber('');
    setPoiDistrict('');
    setPoiCity('');
    setShowPoiForm(true);
  };

  const openEditPoi = (p: CustomPoiRecord) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPoiEditingId(p.id);
    setPoiKind(p.recordKind);
    setPoiTargetOsmType(p.targetOsmType ?? null);
    setPoiTargetOsmId(p.targetOsmId ?? null);
    setPoiName(p.name);
    setPoiCategoryId(p.categoryId);
    setPoiLon(p.lon.toFixed(6));
    setPoiLat(p.lat.toFixed(6));
    setPoiStreet(p.street ?? '');
    setPoiHousenumber(p.housenumber ?? '');
    setPoiDistrict(p.district ?? '');
    setPoiCity(p.city ?? '');
    setShowPoiForm(true);
    setFocusCenter([p.lon, p.lat]);
  };

  const openOverrideOsmPoi = (item: OsmPoiLookupItem) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (item.overrideRecord) {
      openEditPoi(item.overrideRecord);
      return;
    }
    setPoiEditingId(null);
    setPoiKind('override');
    setPoiTargetOsmType(item.osmType);
    setPoiTargetOsmId(item.osmId);
    setPoiName(item.name);
    setPoiCategoryId(item.categoryId);
    setPoiLon(item.lon.toFixed(6));
    setPoiLat(item.lat.toFixed(6));
    setPoiStreet(item.street ?? '');
    setPoiHousenumber(item.housenumber ?? '');
    setPoiDistrict(item.district ?? '');
    setPoiCity(item.city ?? '');
    setShowPoiForm(true);
    setFocusCenter([item.lon, item.lat]);
  };

  const handleSavePoi = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      const payload = {
        recordKind: poiKind,
        targetOsmType: poiTargetOsmType,
        targetOsmId: poiTargetOsmId,
        name: poiName,
        categoryId: poiCategoryId,
        lon: Number(poiLon),
        lat: Number(poiLat),
        street: poiStreet || undefined,
        housenumber: poiHousenumber || undefined,
        district: poiDistrict || undefined,
        city: poiCity || undefined,
        isDeleted: false,
      };
      if (poiEditingId) {
        await authFetch(`/api/custom/pois/${encodeURIComponent(poiEditingId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        await authFetch('/api/custom/pois', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      setShowPoiForm(false);
      setSuccessMsg(
        poiKind === 'override'
          ? 'Override POI OSM berhasil disimpan dan tetap aktif lintas pembaruan PBF.'
          : 'POI kustom berhasil disimpan di tabel terpisah.',
      );
      await loadAllOverlayData();
      if (osmPoiResults.length > 0) {
        await runOsmLookup('poi', osmPoiQuery);
      }
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleHideOsmPoi = async (item: OsmPoiLookupItem) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch('/api/custom/pois', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordKind: 'override',
          targetOsmType: item.osmType,
          targetOsmId: item.osmId,
          name: item.name,
          lon: item.lon,
          lat: item.lat,
          categoryId: item.categoryId,
          isDeleted: true,
        }),
      });
      setSuccessMsg(`POI OSM "${item.name}" disembunyikan di semua dataset PBF.`);
      await loadAllOverlayData();
      await runOsmLookup('poi', osmPoiQuery);
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOrRestorePoi = async (id: string, isOverride: boolean) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch(`/api/custom/pois/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setSuccessMsg(
        isOverride
          ? 'Override dihapus dan POI asli OSM dipulihkan.'
          : 'POI kustom berhasil dihapus.',
      );
      await loadAllOverlayData();
      if (osmPoiResults.length > 0) {
        await runOsmLookup('poi', osmPoiQuery);
      }
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Category handlers
  const openNewCatForm = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setCatEditingId(null);
    setCatIdInput('');
    setCatNameInput('');
    setCatGroupInput('custom');
    setShowCatForm(true);
  };

  const openEditCat = (cat: CustomPoiCategory) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setCatEditingId(cat.categoryId);
    setCatIdInput(String(cat.categoryId));
    setCatNameInput(cat.name);
    setCatGroupInput(cat.groupName);
    setShowCatForm(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      if (catEditingId !== null) {
        await authFetch(`/api/custom/categories/${catEditingId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: catNameInput,
            groupName: catGroupInput,
          }),
        });
        setSuccessMsg(`Kategori #${catEditingId} berhasil diperbarui.`);
      } else {
        const parsedId = catIdInput.trim() ? Number(catIdInput.trim()) : undefined;
        await authFetch('/api/custom/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            categoryId: parsedId,
            name: catNameInput,
            groupName: catGroupInput,
          }),
        });
        setSuccessMsg('Kategori POI baru berhasil ditambahkan.');
      }
      setShowCatForm(false);
      await loadAllOverlayData();
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCategory = async (cat: CustomPoiCategory) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch(`/api/custom/categories/${cat.categoryId}`, {
        method: 'DELETE',
      });
      setSuccessMsg(
        cat.isBuiltIn
          ? `Kategori bawaan "${cat.name}" disembunyikan.`
          : `Kategori "${cat.name}" berhasil dihapus.`,
      );
      await loadAllOverlayData();
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreCategory = async (categoryId: number) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch(`/api/custom/categories/${categoryId}/restore`, {
        method: 'POST',
      });
      setSuccessMsg(`Kategori bawaan #${categoryId} dipulihkan ke pengaturan awal OSM.`);
      await loadAllOverlayData();
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Street handlers
  const openNewStreetForm = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setStreetEditingId(null);
    setStreetKind('custom');
    setStreetTargetWayId(null);
    setStreetTargetOrigName(null);
    setStreetNameInput('');
    setStreetHighwayInput('residential');
    setStreetLon(defaultCenter[0].toFixed(6));
    setStreetLat(defaultCenter[1].toFixed(6));
    setStreetDistrict('');
    setStreetCity('');
    setStreetRadiusM('2000');
    setShowStreetForm(true);
  };

  const openEditStreet = (st: CustomStreetRecord) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setStreetEditingId(st.id);
    setStreetKind(st.recordKind);
    setStreetTargetWayId(st.targetOsmWayId ?? null);
    setStreetTargetOrigName(st.targetOriginalName ?? null);
    setStreetNameInput(st.name);
    setStreetHighwayInput(st.highway || 'residential');
    setStreetLon(st.lon.toFixed(6));
    setStreetLat(st.lat.toFixed(6));
    setStreetDistrict(st.district ?? '');
    setStreetCity(st.city ?? '');
    setStreetRadiusM(String(st.matchRadiusM ?? 2000));
    setShowStreetForm(true);
    setFocusCenter([st.lon, st.lat]);
  };

  const openOverrideOsmStreet = (item: OsmStreetLookupItem) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (item.overrideRecord) {
      openEditStreet(item.overrideRecord);
      return;
    }
    setStreetEditingId(null);
    setStreetKind('override');
    setStreetTargetWayId(item.osmWayId);
    setStreetTargetOrigName(item.name);
    setStreetNameInput(item.name);
    setStreetHighwayInput(item.highway || 'residential');
    setStreetLon(item.lon.toFixed(6));
    setStreetLat(item.lat.toFixed(6));
    setStreetDistrict('');
    setStreetCity('');
    setStreetRadiusM('2000');
    setShowStreetForm(true);
    setFocusCenter([item.lon, item.lat]);
  };

  const handleSaveStreet = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      const payload = {
        recordKind: streetKind,
        targetOsmWayId: streetTargetWayId,
        targetOriginalName: streetTargetOrigName,
        matchLon: streetKind === 'override' ? Number(streetLon) : null,
        matchLat: streetKind === 'override' ? Number(streetLat) : null,
        matchRadiusM: streetKind === 'override' ? Number(streetRadiusM) || 2000 : null,
        name: streetNameInput,
        highway: streetHighwayInput,
        lon: Number(streetLon),
        lat: Number(streetLat),
        district: streetDistrict || undefined,
        city: streetCity || undefined,
        isDeleted: false,
      };
      if (streetEditingId) {
        await authFetch(`/api/custom/streets/${encodeURIComponent(streetEditingId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        await authFetch('/api/custom/streets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      setShowStreetForm(false);
      setSuccessMsg(
        streetKind === 'override'
          ? 'Override nama jalan OSM disimpan dan berlaku pada rute serta pencarian.'
          : 'Entri nama jalan kustom disimpan di tabel terpisah.',
      );
      await loadAllOverlayData();
      if (osmStreetResults.length > 0) {
        await runOsmLookup('street', osmStreetQuery);
      }
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleHideOsmStreet = async (item: OsmStreetLookupItem) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch('/api/custom/streets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordKind: 'override',
          targetOsmWayId: item.osmWayId,
          targetOriginalName: item.name,
          matchLon: item.lon,
          matchLat: item.lat,
          matchRadiusM: 2000,
          name: 'Jalan Tanpa Nama',
          highway: item.highway,
          lon: item.lon,
          lat: item.lat,
          isDeleted: true,
        }),
      });
      setSuccessMsg(`Nama jalan OSM "${item.name}" disembunyikan dari pencarian dan rute.`);
      await loadAllOverlayData();
      await runOsmLookup('street', osmStreetQuery);
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOrRestoreStreet = async (id: string, isOverride: boolean) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await authFetch(`/api/custom/streets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setSuccessMsg(
        isOverride
          ? 'Override dihapus dan nama asli jalan OSM dipulihkan.'
          : 'Entri jalan kustom berhasil dihapus.',
      );
      await loadAllOverlayData();
      if (osmStreetResults.length > 0) {
        await runOsmLookup('street', osmStreetQuery);
      }
      onOverlayChanged();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleFlushCache = async () => {
    if (!isAdmin) return;
    setFlushingCache(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await authFetch('/api/admin/cache/flush', { method: 'POST' });
      setSuccessMsg('Seluruh cache Redis & memori lokal (Tile MVT, Geocode, Routing) berhasil di-invalidate.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setFlushingCache(false);
    }
  };

  const filteredPois = useMemo(() => {
    const q = poiSearch.trim().toLowerCase();
    return pois.filter((p) => {
      if (poiFilter === 'custom' && (p.recordKind !== 'custom' || p.isDeleted)) return false;
      if (poiFilter === 'override' && (p.recordKind !== 'override' || p.isDeleted)) return false;
      if (poiFilter === 'hidden' && !p.isDeleted) return false;
      if (q) {
        const hay = `${p.name} ${p.categoryName} ${p.city ?? ''} ${p.district ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pois, poiFilter, poiSearch]);

  const filteredStreets = useMemo(() => {
    const q = streetSearch.trim().toLowerCase();
    return streets.filter((s) => {
      if (streetFilter === 'custom' && (s.recordKind !== 'custom' || s.isDeleted)) return false;
      if (streetFilter === 'override' && (s.recordKind !== 'override' || s.isDeleted)) return false;
      if (streetFilter === 'hidden' && !s.isDeleted) return false;
      if (q) {
        const hay = `${s.name} ${s.targetOriginalName ?? ''} ${s.city ?? ''} ${s.district ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [streets, streetFilter, streetSearch]);

  const filteredCategories = useMemo(() => {
    const q = categorySearch.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.groupName.toLowerCase().includes(q) ||
        String(c.categoryId).includes(q),
    );
  }, [categories, categorySearch]);

  const mapMarkers = useMemo<MapMarkerInput[]>(() => {
    const list: MapMarkerInput[] = [];

    for (const p of filteredPois.slice(0, 60)) {
      list.push({
        id: `poi:${p.id}`,
        lon: p.lon,
        lat: p.lat,
        label: p.isDeleted ? 'X' : p.recordKind === 'override' ? 'E' : 'P',
        title: p.name,
        color: p.isDeleted ? '#dc2626' : p.recordKind === 'override' ? '#d97706' : '#059669',
        popupHtml: `<strong>${escapeHtml(p.name)}</strong><br/>${escapeHtml(p.categoryName)}<br/><span style="color:#475569">${escapeHtml(p.label)}</span>`,
      });
    }

    for (const s of filteredStreets.slice(0, 60)) {
      list.push({
        id: `str:${s.id}`,
        lon: s.lon,
        lat: s.lat,
        label: 'J',
        title: s.name,
        color: s.isDeleted ? '#dc2626' : '#4f46e5',
        shape: 'square',
        popupHtml: `<strong>${escapeHtml(s.name)}</strong><br/>Jalan (${escapeHtml(s.highway)})`,
      });
    }

    if (subTab === 'pois' && showPoiForm) {
      const lon = Number(poiLon);
      const lat = Number(poiLat);
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        list.push({
          id: 'draft-poi',
          lon,
          lat,
          label: '+',
          title: poiName || 'Lokasi POI Dipilih',
          color: '#2563eb',
          popupHtml: `<strong>${escapeHtml(poiName || 'Titik POI Baru')}</strong>`,
        });
      }
    }

    if (subTab === 'streets' && showStreetForm) {
      const lon = Number(streetLon);
      const lat = Number(streetLat);
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        list.push({
          id: 'draft-street',
          lon,
          lat,
          label: '+',
          title: streetNameInput || 'Lokasi Jalan Dipilih',
          color: '#2563eb',
          shape: 'square',
          popupHtml: `<strong>${escapeHtml(streetNameInput || 'Titik Jalan Baru')}</strong>`,
        });
      }
    }

    return list;
  }, [
    filteredPois,
    filteredStreets,
    subTab,
    showPoiForm,
    poiLon,
    poiLat,
    poiName,
    showStreetForm,
    streetLon,
    streetLat,
    streetNameInput,
  ]);

  const isFullWidthTab = subTab === 'apikeys' || subTab === 'users';

  const visibleTabs = [
    { id: 'pois' as const, label: 'POI', icon: MapPin },
    { id: 'categories' as const, label: 'Kategori', icon: FolderKanban },
    { id: 'streets' as const, label: 'Jalan', icon: Route },
    { id: 'layers' as const, label: 'Layer', icon: Layers },
    ...(isAdmin
      ? [
          { id: 'apikeys' as const, label: 'API Key', icon: KeyRound },
          { id: 'users' as const, label: 'User', icon: Users },
        ]
      : []),
  ];

  return (
    <div className="flex-1 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden bg-slate-50">
      {/* Left Management Workspace (expands to full width on Admin API/Users tabs) */}
      <aside
        className={
          isFullWidthTab
            ? 'w-full flex-1 bg-slate-50 flex flex-col lg:h-full lg:overflow-hidden'
            : 'w-full lg:w-[540px] xl:w-[580px] bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col shrink-0 lg:h-full lg:overflow-hidden'
        }
      >
        {/* Workspace Header */}
        <div className="px-5 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h1 className="text-base font-bold text-slate-900 truncate">
              Kelola Data Spasial{isAdmin ? ', API Key & Pengguna' : ''}
            </h1>
            <div className="text-xs text-slate-500 truncate mt-0.5">
              <span>{pois.length} POI</span>
              <span aria-hidden="true"> · </span>
              <span>{activeCategories.length} Kategori</span>
              <span aria-hidden="true"> · </span>
              <span>{streets.length} Jalan</span>
              <span aria-hidden="true"> · </span>
              <span>Aman lintas update PBF</span>
            </div>
          </div>
          {isAdmin && (
            <button
              type="button"
              disabled={flushingCache}
              onClick={() => void handleFlushCache()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <DatabaseZap className="w-3.5 h-3.5 text-blue-600" />
              <span>{flushingCache ? 'Membersihkan...' : 'Flush Cache'}</span>
            </button>
          )}
        </div>

        {/* Sub-tab Switcher */}
        <div className="px-5 pt-3 pb-2 bg-white border-b border-slate-200 shrink-0">
          <div
            className={`grid gap-1 p-1 bg-slate-100 rounded-md ${
              isAdmin ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-2 sm:grid-cols-4'
            }`}
          >
            {visibleTabs.map((t) => {
              const Icon = t.icon;
              const active = subTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSubTab(t.id);
                    setErrorMsg(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Feedback Banners */}
        {(errorMsg || successMsg) && (
          <div className="px-5 pt-3 shrink-0 space-y-2">
            {errorMsg && (
              <div className="px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="px-3.5 py-2.5 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
                {successMsg}
              </div>
            )}
          </div>
        )}

        {/* Scrollable Tab Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* ===================== TAB 1: POI ===================== */}
          {subTab === 'pois' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                  {(
                    [
                      { id: 'all', label: 'Semua' },
                      { id: 'custom', label: 'Kustom' },
                      { id: 'override', label: 'Override' },
                      { id: 'hidden', label: 'Disembunyikan' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setPoiFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        poiFilter === f.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={openNewPoiForm}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah POI</span>
                </button>
              </div>

              {showPoiForm && (
                <form
                  onSubmit={handleSavePoi}
                  className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold text-slate-900">
                      {poiKind === 'override'
                        ? `Override POI OSM (${poiTargetOsmType}/${poiTargetOsmId})`
                        : poiEditingId
                          ? 'Edit POI Kustom'
                          : 'Tambah POI Kustom Baru'}
                    </h2>
                    <span className="text-[11px] text-blue-700">Klik peta untuk pilih koordinat</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Nama POI
                      </label>
                      <input
                        type="text"
                        required
                        value={poiName}
                        onChange={(e) => setPoiName(e.target.value)}
                        placeholder="Contoh: Gudang Distribusi Utama"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kategori POI
                      </label>
                      <select
                        value={poiCategoryId}
                        onChange={(e) => setPoiCategoryId(Number(e.target.value))}
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      >
                        {activeCategories.map((c) => (
                          <option key={c.categoryId} value={c.categoryId}>
                            {c.name} ({c.groupName} · #{c.categoryId})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Longitude (Lon)
                      </label>
                      <input
                        type="number"
                        step="0.000001"
                        required
                        value={poiLon}
                        onChange={(e) => setPoiLon(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Latitude (Lat)
                      </label>
                      <input
                        type="number"
                        step="0.000001"
                        required
                        value={poiLat}
                        onChange={(e) => setPoiLat(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Nama Jalan
                      </label>
                      <input
                        type="text"
                        value={poiStreet}
                        onChange={(e) => setPoiStreet(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        No. Rumah / Blok
                      </label>
                      <input
                        type="text"
                        value={poiHousenumber}
                        onChange={(e) => setPoiHousenumber(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kecamatan / Wilayah
                      </label>
                      <input
                        type="text"
                        value={poiDistrict}
                        onChange={(e) => setPoiDistrict(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kota / Kabupaten
                      </label>
                      <input
                        type="text"
                        value={poiCity}
                        onChange={(e) => setPoiCity(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowPoiForm(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md cursor-pointer"
                    >
                      {saving ? 'Menyimpan...' : 'Simpan POI'}
                    </button>
                  </div>
                </form>
              )}

              {/* Search saved POIs */}
              <div>
                <input
                  type="text"
                  value={poiSearch}
                  onChange={(e) => setPoiSearch(e.target.value)}
                  placeholder="Saring daftar POI tersimpan..."
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                />
              </div>

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
                {loading ? (
                  <div className="p-4 text-xs text-slate-500 text-center">Memuat data POI...</div>
                ) : filteredPois.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500 text-center space-y-2">
                    <p>Belum ada data POI di tabel terpisah untuk filter ini.</p>
                    <button
                      type="button"
                      onClick={openNewPoiForm}
                      className="text-blue-600 font-medium hover:underline cursor-pointer"
                    >
                      Tambah POI Pertama
                    </button>
                  </div>
                ) : (
                  filteredPois.map((p) => (
                    <div key={p.id} className="p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {p.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span
                            className={
                              p.isDeleted
                                ? 'text-red-600 font-medium'
                                : p.recordKind === 'override'
                                  ? 'text-amber-700 font-medium'
                                  : 'text-emerald-700 font-medium'
                            }
                          >
                            {p.isDeleted
                              ? 'OSM Disembunyikan'
                              : p.recordKind === 'override'
                                ? 'Override OSM'
                                : 'Kustom'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{p.categoryName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {p.lon.toFixed(5)}, {p.lat.toFixed(5)}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setFocusCenter([p.lon, p.lat])}
                          title="Lihat di peta"
                          className="px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                        >
                          Peta
                        </button>
                        {!p.isDeleted && (
                          <button
                            type="button"
                            onClick={() => openEditPoi(p)}
                            title="Edit POI"
                            className="p-1.5 text-slate-600 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            void handleDeleteOrRestorePoi(p.id, p.recordKind === 'override')
                          }
                          title={
                            p.recordKind === 'override'
                              ? 'Hapus override & pulihkan OSM asli'
                              : 'Hapus POI kustom'
                          }
                          className="p-1.5 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                        >
                          {p.recordKind === 'override' ? (
                            <RotateCcw className="w-3.5 h-3.5" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Search active PBF OSM POIs to Override / Hide */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div>
                  <h2 className="text-xs font-semibold text-slate-900">
                    Cari POI Bawaan OSM PBF untuk Diedit atau Disembunyikan
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Perubahan terhadap POI OSM disimpan ke tabel terpisah agar tidak hilang saat
                    pembaruan PBF berikutnya.
                  </p>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={osmPoiQuery}
                    onChange={(e) => setOsmPoiQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void runOsmLookup('poi', osmPoiQuery);
                    }}
                    placeholder="Ketik nama POI OSM (mis. Stasiun, Pelabuhan, Monas)..."
                    className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={osmPoiLoading}
                    onClick={() => void runOsmLookup('poi', osmPoiQuery)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer shrink-0"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{osmPoiLoading ? 'Mencari...' : 'Cari OSM'}</span>
                  </button>
                </div>

                {osmPoiResults.length > 0 && (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-64 overflow-y-auto">
                    {osmPoiResults.map((item) => (
                      <div key={item.id} className="p-3 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 truncate">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate font-mono tabular-nums">
                            {item.osmType}/{item.osmId} · {item.categoryName} · {item.lon.toFixed(5)},{' '}
                            {item.lat.toFixed(5)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setFocusCenter([item.lon, item.lat])}
                            className="px-2 py-1 text-[11px] text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            Peta
                          </button>
                          <button
                            type="button"
                            onClick={() => openOverrideOsmPoi(item)}
                            className="px-2 py-1 text-[11px] font-medium text-blue-700 border border-blue-200 bg-blue-50 rounded hover:bg-blue-100 cursor-pointer"
                          >
                            {item.overrideStatus === 'overridden' ? 'Edit Override' : 'Edit / Timpa'}
                          </button>
                          {item.overrideStatus === 'hidden' && item.overrideRecord ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDeleteOrRestorePoi(item.overrideRecord!.id, true)
                              }
                              className="px-2 py-1 text-[11px] font-medium text-emerald-700 border border-emerald-200 bg-emerald-50 rounded hover:bg-emerald-100 cursor-pointer"
                            >
                              Pulihkan
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleHideOsmPoi(item)}
                              title="Sembunyikan POI ini"
                              className="p-1.5 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                            >
                              <EyeOff className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===================== TAB 2: KATEGORI POI ===================== */}
          {subTab === 'categories' && (
            <>
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                  placeholder="Cari nama, grup, atau ID kategori..."
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                />
                <button
                  type="button"
                  onClick={openNewCatForm}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Kategori</span>
                </button>
              </div>

              {showCatForm && (
                <form
                  onSubmit={handleSaveCategory}
                  className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
                >
                  <h2 className="text-xs font-semibold text-slate-900">
                    {catEditingId !== null
                      ? `Edit Kategori #${catEditingId}`
                      : 'Tambah Kategori POI Baru'}
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        ID Kategori
                      </label>
                      <input
                        type="number"
                        disabled={catEditingId !== null}
                        value={catIdInput}
                        onChange={(e) => setCatIdInput(e.target.value)}
                        placeholder="Otomatis ≥ 1000"
                        className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white disabled:bg-slate-100 text-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Nama Kategori
                      </label>
                      <input
                        type="text"
                        required
                        value={catNameInput}
                        onChange={(e) => setCatNameInput(e.target.value)}
                        placeholder="Contoh: Gudang Logistik"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Grup Kategori
                      </label>
                      <input
                        type="text"
                        list="nr-category-groups"
                        required
                        value={catGroupInput}
                        onChange={(e) => setCatGroupInput(e.target.value)}
                        placeholder="Contoh: logistics, transport, healthcare, custom"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                      <datalist id="nr-category-groups">
                        {uniqueGroupNames.map((g) => (
                          <option key={g} value={g} />
                        ))}
                      </datalist>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCatForm(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md cursor-pointer"
                    >
                      {saving ? 'Menyimpan...' : 'Simpan Kategori'}
                    </button>
                  </div>
                </form>
              )}

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-medium">ID</th>
                      <th className="px-3 py-2 font-medium">Nama Kategori</th>
                      <th className="px-3 py-2 font-medium">Grup</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredCategories.map((c) => (
                      <tr key={c.categoryId} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-700">
                          {c.categoryId}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{c.name}</td>
                        <td className="px-3 py-2 text-slate-600 font-mono">{c.groupName}</td>
                        <td className="px-3 py-2">
                          <span
                            className={
                              c.isDeleted
                                ? 'text-red-600 font-medium'
                                : c.isOverridden
                                  ? 'text-amber-700 font-medium'
                                  : c.isBuiltIn
                                    ? 'text-slate-600'
                                    : 'text-emerald-700 font-medium'
                            }
                          >
                            {c.isDeleted
                              ? 'Disembunyikan'
                              : c.isOverridden
                                ? 'Label Diubah'
                                : c.isBuiltIn
                                  ? 'Bawaan OSM'
                                  : 'Kustom'}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {!c.isDeleted && (
                              <button
                                type="button"
                                onClick={() => openEditCat(c)}
                                title="Edit kategori"
                                className="p-1 text-slate-600 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {c.isBuiltIn && (c.isOverridden || c.isDeleted) ? (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleRestoreCategory(c.categoryId)}
                                title="Pulihkan ke label bawaan OSM"
                                className="p-1 text-emerald-700 border border-slate-300 rounded hover:bg-emerald-50 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void handleDeleteCategory(c)}
                                title={c.isBuiltIn ? 'Sembunyikan kategori' : 'Hapus kategori'}
                                className="p-1 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                              >
                                {c.isBuiltIn ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* ===================== TAB 3: NAMA JALAN ===================== */}
          {subTab === 'streets' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                  {(
                    [
                      { id: 'all', label: 'Semua' },
                      { id: 'override', label: 'Override OSM' },
                      { id: 'custom', label: 'Entri Baru' },
                      { id: 'hidden', label: 'Disembunyikan' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStreetFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        streetFilter === f.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={openNewStreetForm}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Jalan</span>
                </button>
              </div>

              {showStreetForm && (
                <form
                  onSubmit={handleSaveStreet}
                  className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold text-slate-900">
                      {streetKind === 'override'
                        ? `Override Nama Jalan OSM (${streetTargetWayId ? `Way #${streetTargetWayId}` : streetTargetOrigName})`
                        : streetEditingId
                          ? 'Edit Entri Nama Jalan'
                          : 'Tambah Entri Nama Jalan Baru'}
                    </h2>
                    <span className="text-[11px] text-blue-700">Klik peta untuk pilih titik</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        {streetKind === 'override' ? 'Nama Jalan Pengganti' : 'Nama Jalan'}
                      </label>
                      <input
                        type="text"
                        required
                        value={streetNameInput}
                        onChange={(e) => setStreetNameInput(e.target.value)}
                        placeholder="Contoh: Jalan Merdeka Timur"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kelas Jalan
                      </label>
                      <select
                        value={streetHighwayInput}
                        onChange={(e) => setStreetHighwayInput(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      >
                        {HIGHWAY_OPTIONS.map((hw) => (
                          <option key={hw} value={hw}>
                            {hw}
                          </option>
                        ))}
                      </select>
                    </div>

                    {streetKind === 'override' ? (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Radius Cocok Nama (meter)
                        </label>
                        <input
                          type="number"
                          min={50}
                          max={50000}
                          value={streetRadiusM}
                          onChange={(e) => setStreetRadiusM(e.target.value)}
                          className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white text-slate-900"
                        />
                      </div>
                    ) : (
                      <div />
                    )}

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Longitude (Lon)
                      </label>
                      <input
                        type="number"
                        step="0.000001"
                        required
                        value={streetLon}
                        onChange={(e) => setStreetLon(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Latitude (Lat)
                      </label>
                      <input
                        type="number"
                        step="0.000001"
                        required
                        value={streetLat}
                        onChange={(e) => setStreetLat(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kecamatan / Wilayah
                      </label>
                      <input
                        type="text"
                        value={streetDistrict}
                        onChange={(e) => setStreetDistrict(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Kota / Kabupaten
                      </label>
                      <input
                        type="text"
                        value={streetCity}
                        onChange={(e) => setStreetCity(e.target.value)}
                        placeholder="Opsional"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowStreetForm(false)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-md cursor-pointer"
                    >
                      {saving ? 'Menyimpan...' : 'Simpan Nama Jalan'}
                    </button>
                  </div>
                </form>
              )}

              <div>
                <input
                  type="text"
                  value={streetSearch}
                  onChange={(e) => setStreetSearch(e.target.value)}
                  placeholder="Saring daftar nama jalan tersimpan..."
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                />
              </div>

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
                {loading ? (
                  <div className="p-4 text-xs text-slate-500 text-center">Memuat data jalan...</div>
                ) : filteredStreets.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500 text-center space-y-2">
                    <p>Belum ada perubahan atau entri nama jalan di tabel terpisah.</p>
                    <button
                      type="button"
                      onClick={openNewStreetForm}
                      className="text-blue-600 font-medium hover:underline cursor-pointer"
                    >
                      Tambah Nama Jalan Pertama
                    </button>
                  </div>
                ) : (
                  filteredStreets.map((st) => (
                    <div key={st.id} className="p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {st.isDeleted
                            ? `${st.targetOriginalName ?? 'Jalan'} (Disembunyikan)`
                            : st.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span
                            className={
                              st.isDeleted
                                ? 'text-red-600 font-medium'
                                : st.recordKind === 'override'
                                  ? 'text-amber-700 font-medium'
                                  : 'text-emerald-700 font-medium'
                            }
                          >
                            {st.isDeleted
                              ? 'Nama Disembunyikan'
                              : st.recordKind === 'override'
                                ? `Override${st.targetOriginalName ? ` (${st.targetOriginalName})` : ''}`
                                : 'Entri Baru'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{st.highway}</span>
                          {st.targetOsmWayId && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">Way #{st.targetOsmWayId}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {st.lon.toFixed(5)}, {st.lat.toFixed(5)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setFocusCenter([st.lon, st.lat])}
                          className="px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                        >
                          Peta
                        </button>
                        {!st.isDeleted && (
                          <button
                            type="button"
                            onClick={() => openEditStreet(st)}
                            className="p-1.5 text-slate-600 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            void handleDeleteOrRestoreStreet(st.id, st.recordKind === 'override')
                          }
                          title={
                            st.recordKind === 'override'
                              ? 'Hapus override & pulihkan nama asli OSM'
                              : 'Hapus entri jalan kustom'
                          }
                          className="p-1.5 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                        >
                          {st.recordKind === 'override' ? (
                            <RotateCcw className="w-3.5 h-3.5" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Search active PBF OSM Street Names */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div>
                  <h2 className="text-xs font-semibold text-slate-900">
                    Cari Nama Ruas Jalan di Graf OSM PBF Aktif
                  </h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Pilih ruas jalan OSM untuk mengganti namanya pada instruksi belok rute,
                    jaringan peta, dan pencarian geocode lintas pembaruan PBF.
                  </p>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={osmStreetQuery}
                    onChange={(e) => setOsmStreetQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void runOsmLookup('street', osmStreetQuery);
                    }}
                    placeholder="Ketik nama jalan OSM (mis. Thamrin, Sudirman, Gatot)..."
                    className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={osmStreetLoading}
                    onClick={() => void runOsmLookup('street', osmStreetQuery)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer shrink-0"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{osmStreetLoading ? 'Mencari...' : 'Cari Jalan'}</span>
                  </button>
                </div>

                {osmStreetResults.length > 0 && (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-64 overflow-y-auto">
                    {osmStreetResults.map((item, idx) => (
                      <div
                        key={`${item.osmWayId ?? 0}:${item.name}:${idx}`}
                        className="p-3 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 truncate">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate font-mono tabular-nums">
                            {item.highway} · {item.osmWayId ? `Way #${item.osmWayId}` : 'Nama Graf'} ·{' '}
                            {item.lon.toFixed(5)}, {item.lat.toFixed(5)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setFocusCenter([item.lon, item.lat])}
                            className="px-2 py-1 text-[11px] text-slate-700 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            Peta
                          </button>
                          <button
                            type="button"
                            onClick={() => openOverrideOsmStreet(item)}
                            className="px-2 py-1 text-[11px] font-medium text-blue-700 border border-blue-200 bg-blue-50 rounded hover:bg-blue-100 cursor-pointer"
                          >
                            {item.overrideStatus === 'overridden' ? 'Edit Override' : 'Ubah Nama'}
                          </button>
                          {item.overrideStatus === 'hidden' && item.overrideRecord ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDeleteOrRestoreStreet(item.overrideRecord!.id, true)
                              }
                              className="px-2 py-1 text-[11px] font-medium text-emerald-700 border border-emerald-200 bg-emerald-50 rounded hover:bg-emerald-100 cursor-pointer"
                            >
                              Pulihkan
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleHideOsmStreet(item)}
                              title="Sembunyikan nama jalan ini"
                              className="p-1.5 text-red-600 border border-slate-300 rounded hover:bg-red-50 cursor-pointer"
                            >
                              <EyeOff className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ===================== TAB 3B: CUSTOM LAYERS (POSTGIS) ===================== */}
          {subTab === 'layers' && (
            <CustomLayersPanel
              authToken={authToken}
              onAuthExpired={onAuthExpired}
              onLayersChanged={() => {
                setLocalLayersVersion((v) => v + 1);
                onCustomLayersChanged?.();
              }}
            />
          )}

          {/* ===================== TAB 4: API KEYS, CACHE & STATS (Admin) ===================== */}
          {subTab === 'apikeys' && isAdmin && (
            <div className="max-w-6xl mx-auto py-2 space-y-8">
              <ApiKeysPanel authToken={authToken} onAuthExpired={onAuthExpired} />
              <div className="pt-4 border-t border-slate-200 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Statistik Request API &amp; Performa Cache Redis (Admin)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Menampilkan rincian seluruh endpoint, distribusi status HTTP, hit rate cache Redis, dan kontrol reset statistik.
                  </p>
                </div>
                <ApiStatsPanel mode="admin" authToken={authToken} onAuthExpired={onAuthExpired} />
              </div>
            </div>
          )}

          {/* ===================== TAB 5: USER MANAGEMENT RBAC (Admin) ===================== */}
          {subTab === 'users' && isAdmin && (
            <UserManagementPanel
              authToken={authToken}
              currentUserId={currentUserId}
              onAuthExpired={onAuthExpired}
            />
          )}
        </div>
      </aside>

      {/* Interactive Map Picker & Preview Canvas */}
      {!isFullWidthTab && (
        <MapCanvas
          dataset={activeDataset}
          activeService="geocode"
          markers={mapMarkers}
          polylines={[]}
          polygons={[]}
          onMapClick={handleMapClick}
          focusCenter={focusCenter}
          customLayersVersion={localLayersVersion}
          authToken={authToken}
          hintText="Klik titik mana saja di peta untuk mengisi koordinat POI atau Nama Jalan (Hijau = POI kustom, Amber = Override OSM, Ungu = Jalan)"
        />
      )}
    </div>
  );
}
