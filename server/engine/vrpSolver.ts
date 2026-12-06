import type {
  OptimizationJob,
  OptimizationRequest,
  OptimizationVehicle,
  OrsProfile,
  RoutingGraphStore,
} from '../types.ts';
import {
  computeMatrix,
  edgeDurationSeconds,
  encodePolyline,
  findShortestPath,
} from './graphRouter.ts';

function hasAllSkills(vehicleSkills: number[] = [], jobSkills: number[] = []): boolean {
  if (jobSkills.length === 0) return true;
  const vSet = new Set(vehicleSkills);
  return jobSkills.every((s) => vSet.has(s));
}

function addVec(a: number[], b: number[]): number[] {
  const len = Math.max(a.length, b.length);
  const out = new Array<number>(len).fill(0);
  for (let i = 0; i < len; i++) {
    out[i] = (a[i] ?? 0) + (b[i] ?? 0);
  }
  return out;
}

function fitsCapacity(load: number[], capacity: number[] = []): boolean {
  if (capacity.length === 0) return true;
  for (let i = 0; i < capacity.length; i++) {
    if ((load[i] ?? 0) > capacity[i]) return false;
  }
  return true;
}

function matchTimeWindow(arrival: number, windows?: [number, number][]): {
  feasible: boolean;
  startService: number;
  waitTime: number;
} {
  if (!windows || windows.length === 0) {
    return { feasible: true, startService: arrival, waitTime: 0 };
  }
  const sorted = [...windows].sort((a, b) => a[0] - b[0]);
  for (const [earliest, latest] of sorted) {
    if (arrival <= latest) {
      const startService = Math.max(arrival, earliest);
      return {
        feasible: true,
        startService,
        waitTime: Math.max(0, startService - arrival),
      };
    }
  }
  return { feasible: false, startService: arrival, waitTime: 0 };
}

function simulateRoute(
  vehicle: OptimizationVehicle,
  jobs: OptimizationJob[],
  jobPointIdx: Map<number, number>,
  startIdx: number | null,
  endIdx: number | null,
  durations: number[][],
  distances: number[][],
) {
  const vWinStart = vehicle.time_window?.[0] ?? 0;
  const vWinEnd = vehicle.time_window?.[1] ?? Number.MAX_SAFE_INTEGER;

  let totalDelivery: number[] = [];
  for (const j of jobs) {
    if (j.delivery) totalDelivery = addVec(totalDelivery, j.delivery);
  }
  if (!fitsCapacity(totalDelivery, vehicle.capacity)) return null;

  let currentLoad = [...totalDelivery];
  let totalPickup: number[] = [];
  let currentTime = vWinStart;
  let currentLoc = startIdx;
  let totalDuration = 0;
  let totalDistance = 0;
  let totalWaiting = 0;
  let totalService = 0;
  let totalSetup = 0;

  const steps: {
    type: 'start' | 'job' | 'end';
    id?: number;
    description?: string;
    location: [number, number];
    arrival: number;
    duration: number;
    distance: number;
    waiting_time: number;
    service?: number;
    setup?: number;
    load: number[];
  }[] = [];

  if (startIdx !== null && vehicle.start) {
    steps.push({
      type: 'start',
      location: vehicle.start,
      arrival: Math.round(currentTime),
      duration: 0,
      distance: 0,
      waiting_time: 0,
      load: [...currentLoad],
    });
  }

  for (const job of jobs) {
    const jMatIdx = jobPointIdx.get(job.id)!;
    const travelDur = currentLoc !== null ? durations[currentLoc][jMatIdx] : 0;
    const travelDist = currentLoc !== null ? distances[currentLoc][jMatIdx] : 0;
    if (!Number.isFinite(travelDur) || travelDur === null) return null;

    const arrival = currentTime + travelDur;
    const tw = matchTimeWindow(arrival, job.time_windows);
    if (!tw.feasible) return null;

    const setup = job.setup ?? 0;
    const service = job.service ?? 0;
    const depart = tw.startService + setup + service;
    if (depart > vWinEnd) return null;

    if (job.delivery) {
      currentLoad = currentLoad.map((v, i) => Math.max(0, v - (job.delivery?.[i] ?? 0)));
    }
    if (job.pickup) {
      currentLoad = addVec(currentLoad, job.pickup);
      totalPickup = addVec(totalPickup, job.pickup);
    }
    if (!fitsCapacity(currentLoad, vehicle.capacity)) return null;

    totalDuration += travelDur;
    totalDistance += travelDist;
    totalWaiting += tw.waitTime;
    totalService += service;
    totalSetup += setup;

    steps.push({
      type: 'job',
      id: job.id,
      description: job.description,
      location: job.location,
      arrival: Math.round(arrival),
      duration: Math.round(totalDuration),
      distance: Math.round(totalDistance),
      waiting_time: Math.round(tw.waitTime),
      service,
      setup,
      load: [...currentLoad],
    });

    currentTime = depart;
    currentLoc = jMatIdx;
  }

  if (endIdx !== null && vehicle.end) {
    const travelDur = currentLoc !== null ? durations[currentLoc][endIdx] : 0;
    const travelDist = currentLoc !== null ? distances[currentLoc][endIdx] : 0;
    if (!Number.isFinite(travelDur) || travelDur === null) return null;

    const arrival = currentTime + travelDur;
    if (arrival > vWinEnd) return null;

    totalDuration += travelDur;
    totalDistance += travelDist;

    steps.push({
      type: 'end',
      location: vehicle.end,
      arrival: Math.round(arrival),
      duration: Math.round(totalDuration),
      distance: Math.round(totalDistance),
      waiting_time: 0,
      load: [...currentLoad],
    });
  }

  return {
    cost: Math.round(totalDuration + totalWaiting),
    duration: Math.round(totalDuration),
    distance: Math.round(totalDistance),
    waiting_time: Math.round(totalWaiting),
    service: Math.round(totalService),
    setup: Math.round(totalSetup),
    delivery: totalDelivery,
    pickup: totalPickup,
    priority: jobs.reduce((acc, j) => acc + (j.priority ?? 0), 0),
    steps,
  };
}

export async function solveOptimization(graph: RoutingGraphStore, req: OptimizationRequest) {
  if (!Array.isArray(req.jobs) || req.jobs.length === 0 || req.jobs.length > 60) {
    throw new Error('Parameter jobs wajib berisi 1 hingga 60 titik pengiriman/kunjungan.');
  }
  if (!Array.isArray(req.vehicles) || req.vehicles.length === 0 || req.vehicles.length > 15) {
    throw new Error('Parameter vehicles wajib berisi 1 hingga 15 kendaraan.');
  }

  const primaryProfile: OrsProfile = req.vehicles[0].profile ?? 'driving-car';

  const allCoords: [number, number][] = [];
  const jobMatrixIdx = new Map<number, number>();
  const vehicleStartIdx = new Map<number, number | null>();
  const vehicleEndIdx = new Map<number, number | null>();

  const registerPoint = (coord: [number, number]): number => {
    const idx = allCoords.length;
    allCoords.push(coord);
    return idx;
  };

  for (const v of req.vehicles) {
    const sCoord = v.start ?? v.end;
    const eCoord = v.end ?? v.start;
    vehicleStartIdx.set(v.id, sCoord ? registerPoint(sCoord) : null);
    vehicleEndIdx.set(v.id, eCoord ? registerPoint(eCoord) : null);
  }

  for (const j of req.jobs) {
    jobMatrixIdx.set(j.id, registerPoint(j.location));
  }

  const matrixRes = (await computeMatrix(graph, primaryProfile, {
    locations: allCoords,
    metrics: ['duration', 'distance'],
    units: 'm',
  })) as {
    durations: (number | null)[][];
    distances: (number | null)[][];
  };

  const durations = matrixRes.durations.map((row) =>
    row.map((v) => (v === null ? Infinity : v)),
  );
  const distances = matrixRes.distances.map((row) =>
    row.map((v) => (v === null ? Infinity : v)),
  );

  const vehicleRoutes = new Map<number, OptimizationJob[]>();
  for (const v of req.vehicles) {
    vehicleRoutes.set(v.id, []);
  }

  const sortedJobs = [...req.jobs].sort((a, b) => {
    const pDiff = (b.priority ?? 0) - (a.priority ?? 0);
    if (pDiff !== 0) return pDiff;
    const aEnd = a.time_windows?.[0]?.[1] ?? Number.MAX_SAFE_INTEGER;
    const bEnd = b.time_windows?.[0]?.[1] ?? Number.MAX_SAFE_INTEGER;
    return aEnd - bEnd;
  });

  const unassigned: { id: number; location: [number, number]; reason: string }[] = [];

  for (const job of sortedJobs) {
    let bestChoice: {
      vehicleId: number;
      newOrder: OptimizationJob[];
      deltaCost: number;
    } | null = null;

    for (const v of req.vehicles) {
      if (!hasAllSkills(v.skills, job.skills)) continue;
      const currentJobs = vehicleRoutes.get(v.id)!;
      if (v.max_tasks !== undefined && currentJobs.length >= v.max_tasks) continue;

      const sIdx = vehicleStartIdx.get(v.id) ?? null;
      const eIdx = vehicleEndIdx.get(v.id) ?? null;
      const baseSim = simulateRoute(
        v,
        currentJobs,
        jobMatrixIdx,
        sIdx,
        eIdx,
        durations,
        distances,
      );
      const baseCost = baseSim?.cost ?? 0;

      for (let pos = 0; pos <= currentJobs.length; pos++) {
        const candidate = [
          ...currentJobs.slice(0, pos),
          job,
          ...currentJobs.slice(pos),
        ];
        const sim = simulateRoute(
          v,
          candidate,
          jobMatrixIdx,
          sIdx,
          eIdx,
          durations,
          distances,
        );
        if (!sim) continue;
        const deltaCost = sim.cost - baseCost;
        if (!bestChoice || deltaCost < bestChoice.deltaCost) {
          bestChoice = {
            vehicleId: v.id,
            newOrder: candidate,
            deltaCost,
          };
        }
      }
    }

    if (bestChoice) {
      vehicleRoutes.set(bestChoice.vehicleId, bestChoice.newOrder);
    } else {
      unassigned.push({
        id: job.id,
        location: job.location,
        reason: 'Kapasitas, keahlian, atau jendela waktu tidak terpenuhi',
      });
    }
  }

  for (const v of req.vehicles) {
    let jobs = vehicleRoutes.get(v.id)!;
    if (jobs.length < 3) continue;
    const sIdx = vehicleStartIdx.get(v.id) ?? null;
    const eIdx = vehicleEndIdx.get(v.id) ?? null;
    let bestSim = simulateRoute(v, jobs, jobMatrixIdx, sIdx, eIdx, durations, distances);
    if (!bestSim) continue;

    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < jobs.length - 1; i++) {
        for (let k = i + 1; k < jobs.length; k++) {
          const candidate = [
            ...jobs.slice(0, i),
            ...jobs.slice(i, k + 1).reverse(),
            ...jobs.slice(k + 1),
          ];
          const candSim = simulateRoute(
            v,
            candidate,
            jobMatrixIdx,
            sIdx,
            eIdx,
            durations,
            distances,
          );
          if (candSim && candSim.cost < bestSim.cost) {
            jobs = candidate;
            bestSim = candSim;
            improved = true;
          }
        }
      }
    }
    vehicleRoutes.set(v.id, jobs);
  }

  const routes: Record<string, unknown>[] = [];
  let sumCost = 0;
  let sumDuration = 0;
  let sumDistance = 0;
  let sumWaiting = 0;
  let sumService = 0;
  let sumSetup = 0;
  let sumPriority = 0;
  let sumDelivery: number[] = [];
  let sumPickup: number[] = [];
  const includeGeometry = req.options?.g !== false;

  for (const v of req.vehicles) {
    const jobs = vehicleRoutes.get(v.id)!;
    if (jobs.length === 0) continue;

    const sIdx = vehicleStartIdx.get(v.id) ?? null;
    const eIdx = vehicleEndIdx.get(v.id) ?? null;
    const sim = simulateRoute(v, jobs, jobMatrixIdx, sIdx, eIdx, durations, distances);
    if (!sim) continue;

    let geometryEncoded: string | undefined;
    let routeCoords: [number, number][] | undefined;

    if (includeGeometry && sim.steps.length >= 2) {
      const profile: OrsProfile = v.profile ?? primaryProfile;
      const stitchedCoords: [number, number][] = [];

      for (let i = 0; i < sim.steps.length - 1; i++) {
        const fromPt = sim.steps[i].location;
        const toPt = sim.steps[i + 1].location;
        const snA = await graph.snapToNearestNode(fromPt[0], fromPt[1], profile);
        const snB = await graph.snapToNearestNode(toPt[0], toPt[1], profile);
        if (snA && snB) {
          const edges = await findShortestPath(graph, snA.nodeIndex, snB.nodeIndex, profile, 'fastest');
          if (edges && edges.length > 0) {
            if (stitchedCoords.length === 0) {
              const n0 = await graph.getNode(edges[0].from);
              stitchedCoords.push([Number(n0.lon.toFixed(6)), Number(n0.lat.toFixed(6))]);
            }
            for (const e of edges) {
              const nt = await graph.getNode(e.to);
              stitchedCoords.push([Number(nt.lon.toFixed(6)), Number(nt.lat.toFixed(6))]);
              void edgeDurationSeconds(e, profile);
            }
          }
        }
      }

      if (stitchedCoords.length >= 2) {
        geometryEncoded = encodePolyline(stitchedCoords);
        routeCoords = stitchedCoords;
      }
    }

    sumCost += sim.cost;
    sumDuration += sim.duration;
    sumDistance += sim.distance;
    sumWaiting += sim.waiting_time;
    sumService += sim.service;
    sumSetup += sim.setup;
    sumPriority += sim.priority;
    sumDelivery = addVec(sumDelivery, sim.delivery);
    sumPickup = addVec(sumPickup, sim.pickup);

    routes.push({
      vehicle: v.id,
      cost: sim.cost,
      delivery: sim.delivery,
      pickup: sim.pickup,
      setup: sim.setup,
      service: sim.service,
      duration: sim.duration,
      waiting_time: sim.waiting_time,
      priority: sim.priority,
      distance: sim.distance,
      steps: sim.steps,
      geometry: geometryEncoded,
      geojson_coordinates: routeCoords,
    });
  }

  return {
    code: 0,
    summary: {
      cost: sumCost,
      routes: routes.length,
      unassigned: unassigned.length,
      delivery: sumDelivery,
      pickup: sumPickup,
      setup: sumSetup,
      service: sumService,
      duration: sumDuration,
      waiting_time: sumWaiting,
      priority: sumPriority,
      distance: sumDistance,
    },
    unassigned,
    routes,
  };
}
