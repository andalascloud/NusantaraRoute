import express from 'express';
import { requireAdminOrApiKey } from './auth.ts';
import { customOverlayStore } from './customOverlayStore.ts';
import { datasetManager } from './datasetManager.ts';

function parseOptionalNumber(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

export function buildSpatialV1Router(): express.Router {
  const router = express.Router();

  // =========================================================================
  // POI CATEGORIES (/api/v1/poi-categories)
  // =========================================================================

  router.get('/poi-categories', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const includeDeleted = req.query.includeDeleted !== 'false';
    res.json({ categories: customOverlayStore.listCategories(includeDeleted) });
  });

  router.get('/poi-categories/:categoryId', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const categoryId = Number(req.params.categoryId);
    const cat = Number.isInteger(categoryId) ? customOverlayStore.getCategory(categoryId) : undefined;
    if (!cat) {
      res.status(404).json({ error: `Kategori POI #${req.params.categoryId} tidak ditemukan.` });
      return;
    }
    res.json({ category: cat });
  });

  router.post('/poi-categories', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const cat = await customOverlayStore.createCategory({
        categoryId: parseOptionalNumber(req.body?.categoryId),
        groupId: parseOptionalNumber(req.body?.groupId),
        groupName: String(req.body?.groupName ?? 'custom'),
        name: String(req.body?.name ?? ''),
      });
      res.status(201).json({ category: cat });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  const handleCategoryUpdate = async (req: express.Request, res: express.Response) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const cat = await customOverlayStore.updateCategory(categoryId, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        groupName: typeof req.body?.groupName === 'string' ? req.body.groupName : undefined,
        groupId: parseOptionalNumber(req.body?.groupId),
        isDeleted: typeof req.body?.isDeleted === 'boolean' ? req.body.isDeleted : undefined,
      });
      res.json({ category: cat });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  };

  router.put('/poi-categories/:categoryId', requireAdminOrApiKey('spatial:write'), handleCategoryUpdate);
  router.patch('/poi-categories/:categoryId', requireAdminOrApiKey('spatial:write'), handleCategoryUpdate);

  router.post('/poi-categories/:categoryId/hide', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const cat = await customOverlayStore.hideCategory(categoryId);
      res.json({ category: cat });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/poi-categories/:categoryId/restore', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const cat = await customOverlayStore.restoreCategory(categoryId);
      res.json({ category: cat });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/poi-categories/:categoryId', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const categoryId = Number(req.params.categoryId);
      const soft = req.query.soft === 'true' || req.query.hide === 'true';
      await customOverlayStore.deleteCategory(categoryId, { soft });
      res.json({ ok: true, mode: soft ? 'hidden' : 'deleted' });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  // =========================================================================
  // POIS (/api/v1/pois)
  // =========================================================================

  router.get('/pois', requireAdminOrApiKey('spatial:read'), async (req, res) => {
    try {
      const kindRaw = typeof req.query.kind === 'string' ? req.query.kind : 'all';
      const kind =
        kindRaw === 'custom' || kindRaw === 'override' || kindRaw === 'hidden' ? kindRaw : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const categoryId = parseOptionalNumber(req.query.categoryId);
      const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200) || 200));
      const includeOsm = req.query.includeOsm === 'true';

      const overlayPois = customOverlayStore.listPois({ kind, search, categoryId }).slice(0, limit);
      if (!includeOsm) {
        res.json({ total: overlayPois.length, pois: overlayPois });
        return;
      }

      const graph = datasetManager.getActiveGraph();
      const osmMerged = await graph.getPois({
        categoryIds: categoryId ? [categoryId] : undefined,
        names: search ? [search] : undefined,
      });
      res.json({
        total: overlayPois.length,
        pois: overlayPois,
        mergedCount: osmMerged.length,
        mergedPois: osmMerged.slice(0, limit),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/pois/:id', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const poi = customOverlayStore.getPoi(id);
    if (!poi) {
      res.status(404).json({ error: `POI "${id}" tidak ditemukan.` });
      return;
    }
    res.json({ poi });
  });

  router.post('/pois', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const poi = await customOverlayStore.upsertPoi({
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmType:
          req.body?.targetOsmType === 'way'
            ? 'way'
            : req.body?.targetOsmType === 'node'
              ? 'node'
              : null,
        targetOsmId: parseOptionalNumber(req.body?.targetOsmId) ?? null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        street: typeof req.body?.street === 'string' ? req.body.street : undefined,
        housenumber:
          typeof req.body?.housenumber === 'string' ? req.body.housenumber : undefined,
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        country: typeof req.body?.country === 'string' ? req.body.country : undefined,
        categoryId: Number(req.body?.categoryId),
        tags: req.body?.tags,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.status(201).json({ poi });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/pois/batch', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
      if (!rawItems || rawItems.length === 0) {
        res.status(400).json({ error: 'Properti items wajib berupa array minimal 1 POI.' });
        return;
      }
      if (rawItems.length > 200) {
        res.status(400).json({ error: 'Maksimal 200 item POI per batch request.' });
        return;
      }
      const saved = [];
      for (const item of rawItems) {
        const poi = await customOverlayStore.upsertPoi({
          id: typeof item?.id === 'string' ? item.id : undefined,
          recordKind: item?.recordKind === 'override' ? 'override' : 'custom',
          targetOsmType:
            item?.targetOsmType === 'way' ? 'way' : item?.targetOsmType === 'node' ? 'node' : null,
          targetOsmId: parseOptionalNumber(item?.targetOsmId) ?? null,
          name: String(item?.name ?? ''),
          lon: Number(item?.lon),
          lat: Number(item?.lat),
          street: typeof item?.street === 'string' ? item.street : undefined,
          housenumber: typeof item?.housenumber === 'string' ? item.housenumber : undefined,
          district: typeof item?.district === 'string' ? item.district : undefined,
          city: typeof item?.city === 'string' ? item.city : undefined,
          country: typeof item?.country === 'string' ? item.country : undefined,
          categoryId: Number(item?.categoryId),
          tags: item?.tags,
          isDeleted: Boolean(item?.isDeleted),
        });
        saved.push(poi);
      }
      res.status(201).json({ count: saved.length, pois: saved });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/pois/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const existing = customOverlayStore.getPoi(id);
      const isExplicitOverride = req.body?.recordKind === 'override' || id.startsWith('override:');
      if (!existing && !isExplicitOverride) {
        res.status(404).json({ error: `POI "${id}" tidak ditemukan.` });
        return;
      }
      const poi = await customOverlayStore.upsertPoi({
        id,
        recordKind: isExplicitOverride ? 'override' : existing?.recordKind ?? 'custom',
        targetOsmType:
          req.body?.targetOsmType === 'way'
            ? 'way'
            : req.body?.targetOsmType === 'node'
              ? 'node'
              : existing?.targetOsmType ?? null,
        targetOsmId: parseOptionalNumber(req.body?.targetOsmId) ?? existing?.targetOsmId ?? null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        street: typeof req.body?.street === 'string' ? req.body.street : undefined,
        housenumber:
          typeof req.body?.housenumber === 'string' ? req.body.housenumber : undefined,
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        country: typeof req.body?.country === 'string' ? req.body.country : undefined,
        categoryId: Number(req.body?.categoryId),
        tags: req.body?.tags,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.json({ poi });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.patch('/pois/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const poi = await customOverlayStore.patchPoi(id, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        lon: parseOptionalNumber(req.body?.lon),
        lat: parseOptionalNumber(req.body?.lat),
        street:
          req.body?.street === null
            ? null
            : typeof req.body?.street === 'string'
              ? req.body.street
              : undefined,
        housenumber:
          req.body?.housenumber === null
            ? null
            : typeof req.body?.housenumber === 'string'
              ? req.body.housenumber
              : undefined,
        district:
          req.body?.district === null
            ? null
            : typeof req.body?.district === 'string'
              ? req.body.district
              : undefined,
        city:
          req.body?.city === null
            ? null
            : typeof req.body?.city === 'string'
              ? req.body.city
              : undefined,
        country: typeof req.body?.country === 'string' ? req.body.country : undefined,
        categoryId: parseOptionalNumber(req.body?.categoryId),
        tags: req.body?.tags,
        isDeleted: typeof req.body?.isDeleted === 'boolean' ? req.body.isDeleted : undefined,
      });
      res.json({ poi });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/pois/:id/hide', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      if (customOverlayStore.getPoi(id)) {
        const poi = await customOverlayStore.hidePoi(id);
        res.json({ poi });
        return;
      }

      const osmMatch = /^(?:override:|osm:)?(node|way):(\d+)$/.exec(id);
      if (osmMatch) {
        const targetOsmType = osmMatch[1] as 'node' | 'way';
        const targetOsmId = Number(osmMatch[2]);
        const center = datasetManager.getActiveGraph().metadata.center;
        const poi = await customOverlayStore.upsertPoi({
          id: `override:${targetOsmType}:${targetOsmId}`,
          recordKind: 'override',
          targetOsmType,
          targetOsmId,
          name: typeof req.body?.name === 'string' ? req.body.name : 'POI Disembunyikan',
          lon: parseOptionalNumber(req.body?.lon) ?? center[0],
          lat: parseOptionalNumber(req.body?.lat) ?? center[1],
          categoryId: parseOptionalNumber(req.body?.categoryId) ?? 570,
          isDeleted: true,
        });
        res.json({ poi });
        return;
      }

      res.status(404).json({ error: `POI "${id}" tidak ditemukan.` });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/pois/:id/restore', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const result = await customOverlayStore.restorePoi(id);
      res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/pois/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const soft = req.query.soft === 'true' || req.query.hide === 'true';
      if (soft) {
        const poi = await customOverlayStore.hidePoi(id);
        res.json({ ok: true, mode: 'hidden', poi });
        return;
      }
      await customOverlayStore.deletePoi(id);
      res.json({ ok: true, mode: 'deleted' });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  // =========================================================================
  // STREETS (/api/v1/streets)
  // =========================================================================

  router.get('/streets', requireAdminOrApiKey('spatial:read'), async (req, res) => {
    try {
      const kindRaw = typeof req.query.kind === 'string' ? req.query.kind : 'all';
      const kind =
        kindRaw === 'custom' || kindRaw === 'override' || kindRaw === 'hidden' ? kindRaw : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 200) || 200));
      const includeOsm = req.query.includeOsm === 'true';

      const streets = customOverlayStore.listStreets({ kind, search }).slice(0, limit);
      if (!includeOsm) {
        res.json({ total: streets.length, streets });
        return;
      }
      const osmStreets =
        (await datasetManager.getActiveGraph().lookupRawOsmStreets?.(search, Math.min(60, limit))) ??
        [];
      res.json({ total: streets.length, streets, osmStreets });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/streets/:id', requireAdminOrApiKey('spatial:read'), (req, res) => {
    const id = decodeURIComponent(req.params.id);
    const street = customOverlayStore.getStreet(id);
    if (!street) {
      res.status(404).json({ error: `Data jalan "${id}" tidak ditemukan.` });
      return;
    }
    res.json({ street });
  });

  router.post('/streets', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const street = await customOverlayStore.upsertStreet({
        recordKind: req.body?.recordKind === 'override' ? 'override' : 'custom',
        targetOsmWayId: parseOptionalNumber(req.body?.targetOsmWayId) ?? null,
        targetOriginalName:
          typeof req.body?.targetOriginalName === 'string' ? req.body.targetOriginalName : null,
        matchLon: parseOptionalNumber(req.body?.matchLon) ?? null,
        matchLat: parseOptionalNumber(req.body?.matchLat) ?? null,
        matchRadiusM: parseOptionalNumber(req.body?.matchRadiusM) ?? null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        highway: typeof req.body?.highway === 'string' ? req.body.highway : undefined,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.status(201).json({ street });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/streets/batch', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
      if (!rawItems || rawItems.length === 0) {
        res.status(400).json({ error: 'Properti items wajib berupa array minimal 1 data jalan.' });
        return;
      }
      if (rawItems.length > 200) {
        res.status(400).json({ error: 'Maksimal 200 item jalan per batch request.' });
        return;
      }
      const saved = [];
      for (const item of rawItems) {
        const street = await customOverlayStore.upsertStreet({
          id: typeof item?.id === 'string' ? item.id : undefined,
          recordKind: item?.recordKind === 'override' ? 'override' : 'custom',
          targetOsmWayId: parseOptionalNumber(item?.targetOsmWayId) ?? null,
          targetOriginalName:
            typeof item?.targetOriginalName === 'string' ? item.targetOriginalName : null,
          matchLon: parseOptionalNumber(item?.matchLon) ?? null,
          matchLat: parseOptionalNumber(item?.matchLat) ?? null,
          matchRadiusM: parseOptionalNumber(item?.matchRadiusM) ?? null,
          name: String(item?.name ?? ''),
          lon: Number(item?.lon),
          lat: Number(item?.lat),
          district: typeof item?.district === 'string' ? item.district : undefined,
          city: typeof item?.city === 'string' ? item.city : undefined,
          highway: typeof item?.highway === 'string' ? item.highway : undefined,
          isDeleted: Boolean(item?.isDeleted),
        });
        saved.push(street);
      }
      res.status(201).json({ count: saved.length, streets: saved });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/streets/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const existing = customOverlayStore.getStreet(id);
      const isExplicitOverride =
        req.body?.recordKind === 'override' || id.startsWith('override:');
      if (!existing && !isExplicitOverride) {
        res.status(404).json({ error: `Data jalan "${id}" tidak ditemukan.` });
        return;
      }
      const street = await customOverlayStore.upsertStreet({
        id,
        recordKind: isExplicitOverride ? 'override' : existing?.recordKind ?? 'custom',
        targetOsmWayId:
          parseOptionalNumber(req.body?.targetOsmWayId) ?? existing?.targetOsmWayId ?? null,
        targetOriginalName:
          typeof req.body?.targetOriginalName === 'string'
            ? req.body.targetOriginalName
            : existing?.targetOriginalName ?? null,
        matchLon: parseOptionalNumber(req.body?.matchLon) ?? existing?.matchLon ?? null,
        matchLat: parseOptionalNumber(req.body?.matchLat) ?? existing?.matchLat ?? null,
        matchRadiusM: parseOptionalNumber(req.body?.matchRadiusM) ?? existing?.matchRadiusM ?? null,
        name: String(req.body?.name ?? ''),
        lon: Number(req.body?.lon),
        lat: Number(req.body?.lat),
        district: typeof req.body?.district === 'string' ? req.body.district : undefined,
        city: typeof req.body?.city === 'string' ? req.body.city : undefined,
        highway: typeof req.body?.highway === 'string' ? req.body.highway : undefined,
        isDeleted: Boolean(req.body?.isDeleted),
      });
      res.json({ street });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.patch('/streets/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const street = await customOverlayStore.patchStreet(id, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        lon: parseOptionalNumber(req.body?.lon),
        lat: parseOptionalNumber(req.body?.lat),
        district:
          req.body?.district === null
            ? null
            : typeof req.body?.district === 'string'
              ? req.body.district
              : undefined,
        city:
          req.body?.city === null
            ? null
            : typeof req.body?.city === 'string'
              ? req.body.city
              : undefined,
        highway: typeof req.body?.highway === 'string' ? req.body.highway : undefined,
        matchLon: req.body?.matchLon === null ? null : parseOptionalNumber(req.body?.matchLon),
        matchLat: req.body?.matchLat === null ? null : parseOptionalNumber(req.body?.matchLat),
        matchRadiusM:
          req.body?.matchRadiusM === null ? null : parseOptionalNumber(req.body?.matchRadiusM),
        isDeleted: typeof req.body?.isDeleted === 'boolean' ? req.body.isDeleted : undefined,
      });
      res.json({ street });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.post('/streets/:id/hide', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      if (customOverlayStore.getStreet(id)) {
        const street = await customOverlayStore.hideStreet(id);
        res.json({ street });
        return;
      }

      const wayMatch = /^(?:override:|osm:)?way:(\d+)$/.exec(id);
      if (wayMatch || req.body?.targetOsmWayId || req.body?.targetOriginalName) {
        const center = datasetManager.getActiveGraph().metadata.center;
        const wayId = wayMatch
          ? Number(wayMatch[1])
          : parseOptionalNumber(req.body?.targetOsmWayId) ?? null;
        const street = await customOverlayStore.upsertStreet({
          id: wayId ? `override:way:${wayId}` : undefined,
          recordKind: 'override',
          targetOsmWayId: wayId,
          targetOriginalName:
            typeof req.body?.targetOriginalName === 'string' ? req.body.targetOriginalName : null,
          lon: parseOptionalNumber(req.body?.lon) ?? center[0],
          lat: parseOptionalNumber(req.body?.lat) ?? center[1],
          name: typeof req.body?.name === 'string' ? req.body.name : 'Jalan Tanpa Nama',
          highway: typeof req.body?.highway === 'string' ? req.body.highway : 'residential',
          isDeleted: true,
        });
        res.json({ street });
        return;
      }

      res.status(404).json({ error: `Data jalan "${id}" tidak ditemukan.` });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/streets/:id/restore', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const result = await customOverlayStore.restoreStreet(id);
      res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  router.delete('/streets/:id', requireAdminOrApiKey('spatial:write'), async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const soft = req.query.soft === 'true' || req.query.hide === 'true';
      if (soft) {
        const street = await customOverlayStore.hideStreet(id);
        res.json({ ok: true, mode: 'hidden', street });
        return;
      }
      await customOverlayStore.deleteStreet(id);
      res.json({ ok: true, mode: 'deleted' });
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('tidak ditemukan') ? 404 : 400).json({ error: msg });
    }
  });

  return router;
}
