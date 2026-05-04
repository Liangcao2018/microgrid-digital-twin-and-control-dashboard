import {
  startTransition,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  BatteryCharging,
  Bot,
  Cable,
  CircleDollarSign,
  CloudLightning,
  Cpu,
  Download,
  Gauge,
  Leaf,
  Play,
  RotateCcw,
  Save,
  Square,
  SunMedium,
} from 'lucide-react';
import { io, type Socket } from 'socket.io-client';
import {
  DEFAULT_CONTROLLER_PARAMS,
  type ApiResponse,
  type BessControlPayload,
  type ControllerParams,
  type ControllerState,
  type HistoricalAggregate,
  type LoadKey,
  type SimulationRunSummary,
  type SystemSnapshot,
  type TelemetryPoint,
  type TopologyLayoutPayload,
} from 'shared';

import './styles/globals.css';
import './styles/dashboard.css';

const API_BASE = import.meta.env.VITE_API_BASE || '';
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || undefined;

type Notification = {
  type: 'success' | 'warning' | 'critical';
  message: string;
};

type TopologyDragState = {
  busId: number;
};

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  const payload = await response.json() as ApiResponse<T>;
  if (!payload.success || payload.data === undefined) {
    throw new Error(payload.error || 'Unknown API error');
  }

  return payload.data;
}

const fmt = (value: number, digits = 1): string => value.toFixed(digits);

const REALTIME_UNITS: Record<string, string> = {
  totalGeneration: 'kW',
  totalLoad: 'kW',
  gridPower: 'kW',
  pvPower: 'kW',
  windPower: 'kW',
  dieselPower: 'kW',
  bessSocPct: '%',
};

const OPERATIONS_UNITS: Record<string, string> = {
  cost: '$/h',
  carbon: 'kg/h',
};

const buildTooltipFormatter = (unitMap: Record<string, string>) =>
  (value: unknown, name: unknown, item: { dataKey?: string | number } | undefined): [string, string] => {
    const dataKey = typeof item?.dataKey === 'string' ? item.dataKey : '';
    const display = typeof name === 'string' && name ? name : dataKey;
    const unit = unitMap[dataKey] ?? '';
    const formatted = typeof value === 'number'
      ? `${value.toFixed(2)}${unit ? ` ${unit}` : ''}`
      : String(value);
    return [formatted, display];
  };

const statusClass = (level: SystemSnapshot['status']['level']): string => {
  if (level === 'critical') return 'status status-critical';
  if (level === 'warning') return 'status status-warning';
  return 'status status-nominal';
};

type HeadlineField = { key: string; label: string; unit?: string; format?: 'number' | 'string' };

const HEADLINE_FIELDS: Record<ControllerState['type'], HeadlineField[]> = {
  pid: [
    { key: 'error', label: 'Error', unit: 'kW' },
    { key: 'integral', label: 'Integral' },
    { key: 'output', label: 'Output', unit: 'kW' },
  ],
  adaptive: [
    { key: 'error', label: 'Error', unit: 'kW' },
    { key: 'integral', label: 'Integral' },
    { key: 'output', label: 'Output', unit: 'kW' },
  ],
  mpc: [
    { key: 'horizon', label: 'Horizon', unit: 'steps' },
    { key: 'iterations', label: 'Search ops' },
    { key: 'totalCost', label: 'Cost J' },
  ],
  rl: [
    { key: 'episodes', label: 'Episodes' },
    { key: 'qTableSize', label: 'Q-states' },
    { key: 'lastReward', label: 'Reward' },
  ],
  droop: [
    { key: 'deltaF', label: 'Δf', unit: 'Hz' },
    { key: 'deltaV', label: 'ΔV', unit: 'V' },
    { key: 'pOut', label: 'P-droop', unit: 'kW' },
  ],
  fuzzy: [
    { key: 'errorNorm', label: 'Err norm' },
    { key: 'firedRules', label: 'Rules', format: 'string' },
    { key: 'bessCommand', label: 'BESS cmd', unit: 'kW' },
  ],
  hysteresis: [
    { key: 'zone', label: 'Zone', format: 'string' },
    { key: 'operatingState', label: 'State', format: 'string' },
    { key: 'bessCommand', label: 'BESS cmd', unit: 'kW' },
  ],
};

function formatHeadline(field: HeadlineField, value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (field.format === 'string') return String(value);
  if (typeof value === 'number') {
    if (Math.abs(value) >= 100) return value.toFixed(0);
    if (Math.abs(value) >= 10) return value.toFixed(1);
    return value.toFixed(2);
  }
  return String(value);
}

function toControllerParams(
  type: ControllerState['type'],
  params: Record<string, number>,
): ControllerParams {
  switch (type) {
    case 'adaptive':
      return { type, params: params as never } as ControllerParams;
    case 'mpc':
      return { type, params: params as never } as ControllerParams;
    case 'rl':
      return { type, params: params as never } as ControllerParams;
    case 'droop':
      return { type, params: params as never } as ControllerParams;
    case 'fuzzy':
      return { type, params: params as never } as ControllerParams;
    case 'hysteresis':
      return { type, params: params as never } as ControllerParams;
    case 'pid':
    default:
      return { type: 'pid', params: params as never } as ControllerParams;
  }
}

function App() {
  const [snapshot, setSnapshot] = useState<SystemSnapshot | null>(null);
  const [history, setHistory] = useState<TelemetryPoint[]>([]);
  const [runs, setRuns] = useState<SimulationRunSummary[]>([]);
  const [notification, setNotification] = useState<Notification | null>(null);
  const [sourceDraft, setSourceDraft] = useState({
    mode: 'simulation',
    endpoint: '',
    pollingIntervalMs: 5000,
  });
  const [controllerDraft, setControllerDraft] = useState<{
    type: ControllerState['type'];
    goal: ControllerState['goal'];
    active: boolean;
    params: Record<string, number>;
  }>({
    type: 'pid',
    goal: 'balance',
    active: false,
    params: { ...DEFAULT_CONTROLLER_PARAMS.pid.params } as Record<string, number>,
  });
  const [topologyDraft, setTopologyDraft] = useState<TopologyLayoutPayload['buses']>([]);
  const [dragState, setDragState] = useState<TopologyDragState | null>(null);
  const [demoActive, setDemoActive] = useState(false);
  const [demoPhase, setDemoPhase] = useState<{ stage: string; detail: string } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const sourceDirtyRef = useRef(false);
  const controllerDirtyRef = useRef(false);
  const demoTimersRef = useRef<number[]>([]);
  const lastControllerTypeRef = useRef<ControllerState['type'] | null>(null);
  const [diagnosticsFlash, setDiagnosticsFlash] = useState(false);
  const deferredHistory = useDeferredValue(history);

  const syncFromSnapshot = useEffectEvent((nextSnapshot: SystemSnapshot) => {
    startTransition(() => {
      setSnapshot(nextSnapshot);
      if (!sourceDirtyRef.current) {
        setSourceDraft({
          mode: nextSnapshot.dataSource.mode,
          endpoint: nextSnapshot.dataSource.endpoint || '',
          pollingIntervalMs: nextSnapshot.dataSource.pollingIntervalMs,
        });
      }
      if (!controllerDirtyRef.current) {
        setControllerDraft({
          type: nextSnapshot.controller.type,
          goal: nextSnapshot.controller.goal,
          active: nextSnapshot.controller.active,
          params: { ...nextSnapshot.controller.params.params } as Record<string, number>,
        });
      }
      if (!dragState) {
        setTopologyDraft(nextSnapshot.topology.buses);
      }
    });
  });

  const syncHistory = useEffectEvent((points: TelemetryPoint[]) => {
    startTransition(() => {
      setHistory(points);
    });
  });

  type SourceDraft = typeof sourceDraft;
  type ControllerDraftState = typeof controllerDraft;
  const editSourceDraft = (updater: (draft: SourceDraft) => SourceDraft) => {
    sourceDirtyRef.current = true;
    setSourceDraft(updater);
  };
  const editControllerDraft = (updater: (draft: ControllerDraftState) => ControllerDraftState) => {
    controllerDirtyRef.current = true;
    setControllerDraft(updater);
  };

  const loadInitialData = useEffectEvent(async () => {
    const initialSnapshot = await apiRequest<SystemSnapshot>('/api/system/snapshot');
    syncFromSnapshot(initialSnapshot);

    const [historyResult, runsResult] = await Promise.allSettled([
      apiRequest<HistoricalAggregate>('/api/system/history?limit=160'),
      apiRequest<SimulationRunSummary[]>('/api/system/runs?limit=8'),
    ]);

    if (historyResult.status === 'fulfilled') {
      syncHistory(historyResult.value.points);
    } else {
      setNotification({
        type: 'warning',
        message: 'Historical trend feed is temporarily unavailable.',
      });
    }

    if (runsResult.status === 'fulfilled') {
      setRuns(runsResult.value);
    }
  });

  useEffect(() => {
    void loadInitialData();

    const socket = SOCKET_URL ? io(SOCKET_URL, { transports: ['websocket'] }) : io({ transports: ['websocket'] });
    socketRef.current = socket;

    socket.on('simulation:state', syncFromSnapshot);
    socket.on('data:history', syncHistory);
    socket.on('simulation:alert', (alert: Notification) => {
      setNotification(alert);
    });

    return () => {
      socket.disconnect();
    };
  }, [SOCKET_URL, loadInitialData, syncFromSnapshot, syncHistory]);

  useEffect(() => {
    if (!notification) return undefined;
    const timer = window.setTimeout(() => setNotification(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notification]);

  useEffect(() => () => {
    demoTimersRef.current.forEach((id) => window.clearTimeout(id));
    demoTimersRef.current = [];
  }, []);

  useEffect(() => {
    const next = snapshot?.controller.type ?? null;
    const prev = lastControllerTypeRef.current;
    if (prev !== null && next !== null && prev !== next) {
      setDiagnosticsFlash(true);
      const id = window.setTimeout(() => setDiagnosticsFlash(false), 1400);
      lastControllerTypeRef.current = next;
      return () => window.clearTimeout(id);
    }
    lastControllerTypeRef.current = next;
    return undefined;
  }, [snapshot?.controller.type]);

  const chartData = useMemo(() => deferredHistory.map((point) => ({
    ...point,
    timeLabel: new Date(point.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    bessSocPct: point.bessSoc * 100,
    pvPower: parseFloat((point.pv1Power + point.pv2Power).toFixed(2)),
  })), [deferredHistory]);

  const callEndpoint = async <T,>(path: string, init?: RequestInit): Promise<T | null> => {
    try {
      return await apiRequest<T>(path, init);
    } catch (error) {
      setNotification({
        type: 'critical',
        message: error instanceof Error ? error.message : 'Request failed',
      });
      return null;
    }
  };

  const saveController = async () => {
    const data = await callEndpoint<SystemSnapshot>('/api/control/controller', {
      method: 'PATCH',
      body: JSON.stringify({
        type: controllerDraft.type,
        goal: controllerDraft.goal,
        active: controllerDraft.active,
        params: toControllerParams(controllerDraft.type, controllerDraft.params),
      }),
    });
    if (data) {
      controllerDirtyRef.current = false;
      syncFromSnapshot(data);
      setNotification({ type: 'success', message: 'Controller profile saved' });
    }
  };

  const saveSource = async () => {
    const data = await callEndpoint<SystemSnapshot>('/api/data-source', {
      method: 'PUT',
      body: JSON.stringify(sourceDraft),
    });
    if (data) {
      sourceDirtyRef.current = false;
      syncFromSnapshot(data);
      setNotification({ type: 'success', message: 'Data source updated' });
    }
  };

  const saveTopology = async () => {
    const data = await callEndpoint<SystemSnapshot>('/api/topology', {
      method: 'PUT',
      body: JSON.stringify({
        buses: topologyDraft,
        viewport: snapshot?.topology.viewport,
      }),
    });
    if (data) {
      syncFromSnapshot(data);
      setNotification({ type: 'success', message: 'Topology layout saved' });
    }
  };

  const cancelDemo = () => {
    demoTimersRef.current.forEach((id) => window.clearTimeout(id));
    demoTimersRef.current = [];
    setDemoActive(false);
    setDemoPhase(null);
  };

  const runDemo = async () => {
    if (demoActive) {
      cancelDemo();
      return;
    }
    sourceDirtyRef.current = false;
    controllerDirtyRef.current = false;
    setDemoActive(true);

    const apply = async (path: string, body: object) => {
      const data = await callEndpoint<SystemSnapshot>(path, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      if (data) syncFromSnapshot(data);
    };
    const setWeather = (irradiance: number, windSpeed?: number) => apply(
      '/api/control/weather',
      windSpeed === undefined ? { irradiance } : { irradiance, windSpeed },
    );
    const setController = (patch: object) => apply('/api/control/controller', patch);
    const setSettings = (patch: object) => apply('/api/control/settings', patch);

    if (!snapshot?.running) {
      const data = await callEndpoint<SystemSnapshot>('/api/simulation/start', { method: 'POST' });
      if (data) syncFromSnapshot(data);
    }
    await setSettings({ weatherAuto: false, loadAuto: false });

    const schedule = (atSec: number, fn: () => void) => {
      const id = window.setTimeout(fn, atSec * 1000);
      demoTimersRef.current.push(id);
    };

    setDemoPhase({ stage: 'A · Cloud roll-in', detail: 'Irradiance 800 → 80 W/m². Watch PV output collapse, wind compensates.' });
    schedule(0, () => void setWeather(800, 7));
    schedule(3, () => void setWeather(550, 9));
    schedule(6, () => void setWeather(300, 11));
    schedule(9, () => void setWeather(150, 13));
    schedule(12, () => void setWeather(80, 15));

    schedule(15, () => {
      setDemoPhase({ stage: 'B · Algorithm showdown', detail: 'PID → MPC → RL on the same plant (20s each). Watch Diagnostics change.' });
      void setController({
        type: 'pid', goal: 'balance', active: true,
        params: { type: 'pid', params: DEFAULT_CONTROLLER_PARAMS.pid.params },
      });
    });
    schedule(35, () => void setController({
      type: 'mpc', goal: 'balance', active: true,
      params: { type: 'mpc', params: DEFAULT_CONTROLLER_PARAMS.mpc.params },
    }));
    schedule(55, () => void setController({
      type: 'rl', goal: 'balance', active: true,
      params: { type: 'rl', params: DEFAULT_CONTROLLER_PARAMS.rl.params },
    }));

    schedule(75, () => {
      setDemoPhase({ stage: 'C · Goal sweep', detail: 'Same MPC, three objectives: balance → economic → carbon.' });
      void setController({
        type: 'mpc', goal: 'balance', active: true,
        params: { type: 'mpc', params: DEFAULT_CONTROLLER_PARAMS.mpc.params },
      });
    });
    schedule(83, () => void setController({ type: 'mpc', goal: 'economic', active: true }));
    schedule(91, () => void setController({ type: 'mpc', goal: 'carbon', active: true }));

    schedule(100, () => {
      setDemoPhase({ stage: 'Demo complete', detail: 'Restoring auto weather and disabling controller.' });
      void setSettings({ weatherAuto: true, loadAuto: true });
      void setController({ active: false });
    });
    schedule(104, () => {
      setDemoActive(false);
      setDemoPhase(null);
      demoTimersRef.current = [];
    });
  };

  const onDragMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragState || !svgRef.current) return;
    const bounds = svgRef.current.getBoundingClientRect();
    const nextX = ((event.clientX - bounds.left) / bounds.width) * 100;
    const nextY = ((event.clientY - bounds.top) / bounds.height) * 100;
    setTopologyDraft((current) => current.map((bus) => (
      bus.id === dragState.busId
        ? { ...bus, x: Math.max(4, Math.min(96, nextX)), y: Math.max(4, Math.min(96, nextY)) }
        : bus
    )));
  };

  if (!snapshot) {
    return (
      <main className="app-shell app-loading">
        <div className="loading-panel">
          <Bot size={28} />
          <div>
            <h1>Booting microgrid twin</h1>
            <p>Connecting dashboard, telemetry storage, and live control services.</p>
          </div>
        </div>
      </main>
    );
  }

  const topologyLookup = new Map(topologyDraft.map((bus) => [bus.id, bus]));
  const activeParams = controllerDraft.params;

  return (
    <main className="app-shell">
      <header className="masthead">
        <div className="masthead-copy">
          <h1>Microgrid digital twin and control platform</h1>
          <p>
            Database-backed telemetry, hybrid simulation and live HTTP ingestion, controller tuning,
            historical analytics, and editable topology in one frontend.
          </p>
        </div>

        <div className="masthead-meta">
          <div className={statusClass(snapshot.status.level)}>
            <span className="status-dot" />
            <span>{snapshot.status.message}</span>
          </div>
          <div className="source-chip">
            <Cable size={18} />
            <span>{snapshot.sourceMode.toUpperCase()}</span>
          </div>
          <div className="source-chip">
            <Gauge size={18} />
            <span>{snapshot.running ? 'RUNNING' : 'IDLE'}</span>
          </div>
          <button
            className={demoActive ? 'primary demo-button active' : 'primary demo-button'}
            onClick={() => void runDemo()}
            title="Run a ~105-second guided demo: cloud event → controller showdown (20s each) → goal sweep"
          >
            <Bot size={16} />
            {demoActive ? 'Stop demo' : 'Run demo'}
          </button>
        </div>
      </header>

      {notification && (
        <div className={`notification notification-${notification.type}`}>
          <AlertTriangle size={16} />
          <span>{notification.message}</span>
        </div>
      )}

      {demoPhase && (
        <div className="demo-banner">
          <div className="demo-banner-copy">
            <strong>{demoPhase.stage}</strong>
            <div><span>{demoPhase.detail}</span></div>
            <div className="demo-ticker">
              <span><em>Irradiance</em>{fmt(snapshot.weather.irradiance, 0)} W/m²</span>
              <span><em>PV</em>{fmt(snapshot.devices.pv1.powerKw + snapshot.devices.pv2.powerKw)} kW</span>
              <span><em>Wind</em>{fmt(snapshot.devices.wind.powerKw)} kW</span>
              <span><em>Diesel</em>{fmt(snapshot.devices.diesel.powerKw)} kW</span>
              <span><em>Algorithm</em>{snapshot.controller.type.toUpperCase()}</span>
              <span><em>Goal</em>{snapshot.controller.goal}</span>
              {typeof snapshot.controller.diagnostics.policy === 'string' && (
                <span className="demo-policy"><em>Policy</em>{snapshot.controller.diagnostics.policy}</span>
              )}
            </div>
          </div>
          <button className="secondary" onClick={cancelDemo}>
            <Square size={14} />
            Cancel
          </button>
        </div>
      )}

      <section className="metric-grid">
        <article className="metric-card">
          <div className="metric-head"><SunMedium size={18} /> Generation</div>
          <strong>{fmt(snapshot.metrics.totalGeneration)} kW</strong>
          <span>Renewables {fmt(snapshot.metrics.renewablePercent)}%</span>
        </article>
        <article className="metric-card accent-purple">
          <div className="metric-head"><CloudLightning size={18} /> Demand</div>
          <strong>{fmt(snapshot.metrics.totalLoad)} kW</strong>
          <span>Self-sufficiency {fmt(snapshot.metrics.selfSufficiency)}%</span>
        </article>
        <article className="metric-card accent-cyan">
          <div className="metric-head"><Cable size={18} /> Grid exchange</div>
          <strong>{fmt(snapshot.devices.grid.powerKw)} kW</strong>
          <span>Peak import {fmt(snapshot.metrics.peakGrid)} kW</span>
        </article>
        <article className="metric-card accent-amber">
          <div className="metric-head"><BatteryCharging size={18} /> BESS</div>
          <strong>{fmt(snapshot.devices.bess.soc * 100)}%</strong>
          <span>{snapshot.devices.bess.mode} / {fmt(snapshot.devices.bess.powerKw)} kW</span>
        </article>
        <article className="metric-card accent-emerald">
          <div className="metric-head"><CircleDollarSign size={18} /> Cost</div>
          <strong>${fmt(snapshot.metrics.operatingCost, 2)}/h</strong>
          <span>Grid price ${fmt(snapshot.devices.grid.pricePerKwh, 2)}/kWh</span>
        </article>
        <article className="metric-card accent-red">
          <div className="metric-head"><Leaf size={18} /> Carbon</div>
          <strong>{fmt(snapshot.metrics.carbonEmissions, 2)} kg/h</strong>
          <span>Voltage score {fmt(snapshot.metrics.voltageScore, 3)}</span>
        </article>
      </section>

      <section className="workspace-grid">
        <div className="stack-column">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Simulation</span>
                <h2>Run control</h2>
              </div>
              <div className="button-row compact">
                <button className="primary" onClick={() => void callEndpoint<SystemSnapshot>(`/api/simulation/${snapshot.running ? 'stop' : 'start'}`, { method: 'POST' }).then((data) => data && syncFromSnapshot(data))}>
                  {snapshot.running ? <Square size={16} /> : <Play size={16} />}
                  {snapshot.running ? 'Stop' : 'Start'}
                </button>
                <button className="secondary" onClick={() => void callEndpoint<SystemSnapshot>('/api/simulation/reset', { method: 'POST' }).then((data) => data && syncFromSnapshot(data))}>
                  <RotateCcw size={16} />
                  Reset
                </button>
                <a className="secondary anchor-button" href={`${API_BASE}/api/system/export.csv?limit=720`} target="_blank" rel="noreferrer">
                  <Download size={16} />
                  CSV
                </a>
              </div>
            </div>

            <div className="inline-stats">
              <div><span>Sim time</span><strong>{Math.floor(snapshot.simTime / 60)} min</strong></div>
              <div><span>Connection</span><strong>{snapshot.dataSource.connectionState}</strong></div>
              <div><span>Last sync</span><strong>{snapshot.dataSource.lastSyncAt ? new Date(snapshot.dataSource.lastSyncAt).toLocaleTimeString() : 'n/a'}</strong></div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Inputs</span>
                <h2>Weather and load controls</h2>
              </div>
            </div>

            <div className="toggle-row dual-toggle">
              <button className={snapshot.settings.weatherAuto ? 'toggle active' : 'toggle'} onClick={() => void callEndpoint<SystemSnapshot>('/api/control/settings', { method: 'PATCH', body: JSON.stringify({ weatherAuto: !snapshot.settings.weatherAuto }) }).then((data) => data && syncFromSnapshot(data))}>
                Auto weather {snapshot.settings.weatherAuto ? 'on' : 'off'}
              </button>
              <button className={snapshot.settings.loadAuto ? 'toggle active' : 'toggle'} onClick={() => void callEndpoint<SystemSnapshot>('/api/control/settings', { method: 'PATCH', body: JSON.stringify({ loadAuto: !snapshot.settings.loadAuto }) }).then((data) => data && syncFromSnapshot(data))}>
                Auto loads {snapshot.settings.loadAuto ? 'on' : 'off'}
              </button>
            </div>

            <div className="slider-stack">
              <label>
                <span>Irradiance <strong>{fmt(snapshot.weather.irradiance, 0)} W/m²</strong></span>
                <input type="range" min={0} max={1000} step={10} value={snapshot.weather.irradiance} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/weather', { method: 'PATCH', body: JSON.stringify({ irradiance: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>Wind speed <strong>{fmt(snapshot.weather.windSpeed)} m/s</strong></span>
                <input type="range" min={0} max={25} step={0.1} value={snapshot.weather.windSpeed} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/weather', { method: 'PATCH', body: JSON.stringify({ windSpeed: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>Temperature <strong>{fmt(snapshot.weather.temperature)} °C</strong></span>
                <input type="range" min={-10} max={40} step={0.5} value={snapshot.weather.temperature} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/weather', { method: 'PATCH', body: JSON.stringify({ temperature: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>Cloud cover <strong>{fmt(snapshot.weather.cloudCover * 100, 0)}%</strong></span>
                <input type="range" min={0} max={1} step={0.01} value={snapshot.weather.cloudCover} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/weather', { method: 'PATCH', body: JSON.stringify({ cloudCover: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>Building <strong>{fmt(snapshot.devices.buildingLoad.powerKw)} kW</strong></span>
                <input type="range" min={0} max={150} step={1} value={snapshot.devices.buildingLoad.powerKw} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/load', { method: 'PATCH', body: JSON.stringify({ load: 'buildingLoad' satisfies LoadKey, value: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>CCG <strong>{fmt(snapshot.devices.ccgLoad.powerKw)} kW</strong></span>
                <input type="range" min={0} max={40} step={1} value={snapshot.devices.ccgLoad.powerKw} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/load', { method: 'PATCH', body: JSON.stringify({ load: 'ccgLoad' satisfies LoadKey, value: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
              <label>
                <span>EV charging <strong>{fmt(snapshot.devices.evLoad.powerKw)} kW</strong></span>
                <input type="range" min={0} max={100} step={1} value={snapshot.devices.evLoad.powerKw} onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/load', { method: 'PATCH', body: JSON.stringify({ load: 'evLoad' satisfies LoadKey, value: Number(event.target.value) }) }).then((data) => data && syncFromSnapshot(data))} />
              </label>
            </div>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Controller</span>
                <h2>Algorithm orchestration</h2>
              </div>
            </div>

            <div className="form-grid">
              <label>
                <span>Algorithm</span>
                <select
                  value={controllerDraft.type}
                  onChange={(event) => {
                    const nextType = event.target.value as ControllerState['type'];
                    editControllerDraft((draft) => ({
                      ...draft,
                      type: nextType,
                      params: { ...DEFAULT_CONTROLLER_PARAMS[nextType].params } as Record<string, number>,
                    }));
                  }}
                >
                  <option value="pid">PID</option>
                  <option value="adaptive">Adaptive PID</option>
                  <option value="mpc">MPC</option>
                  <option value="rl">RL</option>
                  <option value="droop">Droop</option>
                  <option value="fuzzy">Fuzzy</option>
                  <option value="hysteresis">Hysteresis</option>
                </select>
              </label>

              <label>
                <span>Goal</span>
                <select value={controllerDraft.goal} onChange={(event) => editControllerDraft((draft) => ({ ...draft, goal: event.target.value as ControllerState['goal'] }))}>
                  <option value="balance">Power balance</option>
                  <option value="economic">Economic dispatch</option>
                  <option value="carbon">Carbon minimization</option>
                  <option value="peak">Peak shaving</option>
                  <option value="self">Self sufficiency</option>
                </select>
              </label>
            </div>

            <div className="toggle-row">
              <button className={controllerDraft.active ? 'toggle active' : 'toggle'} onClick={() => editControllerDraft((draft) => ({ ...draft, active: !draft.active }))}>
                Controller {controllerDraft.active ? 'enabled' : 'disabled'}
              </button>
            </div>

            <div className="param-grid">
              {Object.entries(activeParams).map(([key, value]) => (
                <label key={key}>
                  <span>{key}</span>
                  <input
                    type="number"
                    step="0.1"
                    value={value}
                    onChange={(event) => editControllerDraft((draft) => ({
                      ...draft,
                      params: {
                        ...draft.params,
                        [key]: Number(event.target.value),
                      },
                    }))}
                  />
                </label>
              ))}
            </div>

            <button className="primary wide" onClick={() => void saveController()}>
              <Cpu size={16} />
              Save controller profile
            </button>

            <div className="diagnostics">
              <h3 className={diagnosticsFlash ? 'diagnostics-title flash' : 'diagnostics-title'}>
                Diagnostics — {snapshot.controller.type.toUpperCase()}
              </h3>
              <div className="diagnostic-cards">
                {HEADLINE_FIELDS[snapshot.controller.type].map((field) => (
                  <div key={field.key} className="diagnostic-card">
                    <span>{field.label}</span>
                    <strong>
                      {formatHeadline(field, snapshot.controller.diagnostics[field.key])}
                      {field.unit ? <em>{field.unit}</em> : null}
                    </strong>
                  </div>
                ))}
                {typeof snapshot.controller.diagnostics.policy === 'string' && (
                  <div className="diagnostic-card policy">
                    <span>Active policy override</span>
                    <strong>{snapshot.controller.diagnostics.policy}</strong>
                  </div>
                )}
              </div>
              {Object.entries(snapshot.controller.diagnostics).slice(0, 10).map(([key, value]) => (
                <div key={key} className="diagnostic-row">
                  <span>{key}</span>
                  <strong>{typeof value === 'number' ? fmt(value, 2) : String(value)}</strong>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="center-column">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Assets</span>
                <h2>DER and storage controls</h2>
              </div>
            </div>

            <div className="device-grid">
              {([
                ['pv1', 'PV Array 1', snapshot.devices.pv1.enabled, snapshot.devices.pv1.powerKw],
                ['pv2', 'PV Array 2', snapshot.devices.pv2.enabled, snapshot.devices.pv2.powerKw],
                ['wind', 'Wind Turbine', snapshot.devices.wind.enabled, snapshot.devices.wind.powerKw],
                ['diesel', 'Diesel Generator', snapshot.devices.diesel.enabled, snapshot.devices.diesel.powerKw],
              ] as const).map(([device, label, enabled, power]) => (
                <button key={device} className={enabled ? 'device-card active' : 'device-card'} onClick={() => void callEndpoint<SystemSnapshot>('/api/control/device', { method: 'PATCH', body: JSON.stringify({ device, enabled: !enabled }) }).then((data) => data && syncFromSnapshot(data))}>
                  <span>{label}</span>
                  <strong>{fmt(power)} kW</strong>
                </button>
              ))}
            </div>

            <div className="button-row four-up">
              {(['auto', 'idle', 'charge', 'discharge'] as const).map((mode) => (
                <button key={mode} className={snapshot.devices.bess.mode === mode ? 'secondary active' : 'secondary'} onClick={() => void callEndpoint<SystemSnapshot>('/api/control/bess', { method: 'PATCH', body: JSON.stringify({ mode, setpoint: Math.abs(snapshot.devices.bess.commandKw) || 24 } satisfies BessControlPayload) }).then((data) => data && syncFromSnapshot(data))}>
                  {mode}
                </button>
              ))}
            </div>

            <label className="slider-label">
              <span>BESS setpoint <strong>{fmt(Math.abs(snapshot.devices.bess.commandKw))} kW</strong></span>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={Math.abs(snapshot.devices.bess.commandKw)}
                onChange={(event) => void callEndpoint<SystemSnapshot>('/api/control/bess', { method: 'PATCH', body: JSON.stringify({ mode: snapshot.devices.bess.mode, setpoint: Number(event.target.value) } satisfies BessControlPayload) }).then((data) => data && syncFromSnapshot(data))}
              />
            </label>
          </section>

          <section className="panel chart-panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Realtime</span>
                <h2>Generation, load, grid, and storage</h2>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={320}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(120,140,180,0.12)" />
                <XAxis dataKey="timeLabel" tick={{ fill: '#9aa8c8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#9aa8c8', fontSize: 11 }} label={{ value: 'kW · % SOC', angle: -90, position: 'insideLeft', fill: '#7d8db0', fontSize: 11, dy: 40 }} />
                <Tooltip
                  contentStyle={{ background: '#101624', border: '1px solid #293348', borderRadius: 14 }}
                  formatter={buildTooltipFormatter(REALTIME_UNITS)}
                />
                <Legend />
                <Line type="monotone" dataKey="totalGeneration" stroke="#7de3ba" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="totalLoad" stroke="#9d8cff" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="gridPower" stroke="#60d4ff" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="bessSocPct" stroke="#ffbf69" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="pvPower" name="PV" stroke="#f4d35e" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                <Line type="monotone" dataKey="windPower" name="Wind" stroke="#5fb6ff" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                <Line type="monotone" dataKey="dieselPower" name="Diesel" stroke="#ff7d7d" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </section>

          <section className="panel chart-panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Operations</span>
                <h2>Cost and carbon trends</h2>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <AreaChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(120,140,180,0.12)" />
                <XAxis dataKey="timeLabel" tick={{ fill: '#9aa8c8', fontSize: 11 }} />
                <YAxis tick={{ fill: '#9aa8c8', fontSize: 11 }} label={{ value: '$/h · kg/h', angle: -90, position: 'insideLeft', fill: '#7d8db0', fontSize: 11, dy: 40 }} />
                <Tooltip
                  contentStyle={{ background: '#101624', border: '1px solid #293348', borderRadius: 14 }}
                  formatter={buildTooltipFormatter(OPERATIONS_UNITS)}
                />
                <Legend />
                <Area type="monotone" dataKey="cost" stroke="#f4b860" fill="rgba(244,184,96,0.24)" />
                <Area type="monotone" dataKey="carbon" stroke="#ff7d7d" fill="rgba(255,125,125,0.18)" />
              </AreaChart>
            </ResponsiveContainer>
            <p className="panel-footnote">
              Instantaneous rates per simulation tick.
              <strong> Cost</strong> = grid_import × tiered_price ($0.11/$0.18/$0.24 per kWh by load) + diesel × $0.23 + |bess| × $0.035.
              <strong> Carbon</strong> = grid_import × {snapshot.sourceMode === 'external' ? '0.42' : '0.37'} kg/kWh + diesel × 0.78 kg/kWh.
              Reverse export to grid is clipped to zero in both.
            </p>
          </section>
        </div>

        <div className="stack-column">
          <section className="panel tall-panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Topology</span>
                <h2>Interactive network layout</h2>
              </div>
              <div className="button-row compact">
                <button className="secondary" onClick={() => setTopologyDraft(snapshot.topology.buses)}>
                  <RotateCcw size={16} />
                  Revert
                </button>
                <button className="secondary" onClick={() => void saveTopology()}>
                  <Save size={16} />
                  Save layout
                </button>
              </div>
            </div>

            <svg
              ref={svgRef}
              viewBox="0 0 100 100"
              className="topology-canvas"
              onPointerMove={onDragMove}
              onPointerUp={() => setDragState(null)}
              onPointerLeave={() => setDragState(null)}
            >
              {snapshot.topology.lines.map((line) => {
                const from = topologyLookup.get(line.from);
                const to = topologyLookup.get(line.to);
                if (!from || !to) return null;
                const stress = Math.abs(line.powerKw || 0);
                const stroke = stress > 60 ? '#ff8282' : stress > 30 ? '#ffc56d' : '#76e2b7';
                return (
                  <line
                    key={`${line.from}-${line.to}`}
                    x1={from.x}
                    y1={from.y}
                    x2={to.x}
                    y2={to.y}
                    stroke={stroke}
                    strokeWidth={1.3 + Math.min(stress / 45, 2.3)}
                    strokeLinecap="round"
                    opacity={0.9}
                  />
                );
              })}

              {snapshot.topology.lines.map((line) => {
                const power = line.powerKw ?? 0;
                const stress = Math.abs(power);
                if (stress < 0.5) return null;
                const startId = power >= 0 ? line.from : line.to;
                const endId = power >= 0 ? line.to : line.from;
                const a = topologyLookup.get(startId);
                const b = topologyLookup.get(endId);
                if (!a || !b) return null;
                const duration = Math.max(0.7, Math.min(5, 80 / stress)).toFixed(2);
                return (
                  <line
                    key={`flow-${line.from}-${line.to}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className="flow-particle"
                    style={{ animationDuration: `${duration}s` }}
                  />
                );
              })}

              {topologyDraft.map((bus) => {
                const severity = bus.voltagePu && (bus.voltagePu < 0.95 || bus.voltagePu > 1.05)
                  ? 'critical'
                  : bus.voltagePu && (bus.voltagePu < 0.97 || bus.voltagePu > 1.03)
                    ? 'warning'
                    : 'nominal';
                return (
                  <g
                    key={bus.id}
                    transform={`translate(${bus.x}, ${bus.y})`}
                    className={`bus-node ${severity}`}
                    onPointerDown={() => setDragState({ busId: bus.id })}
                  >
                    <circle r={bus.type === 'generator' || bus.type === 'storage' ? 3.2 : 2.6} />
                    <text y={-4.6}>{bus.name}</text>
                    <text y={6.2} className="bus-sub">
                      {bus.voltagePu ? `${fmt(bus.voltagePu, 3)} pu` : `${bus.voltage} V`}
                    </text>
                  </g>
                );
              })}
            </svg>
            <p className="panel-footnote">Drag buses to modify positions and persist the layout to Postgres. Voltage coloring reflects the latest system snapshot.</p>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Ingestion</span>
                <h2>Simulation and real source switching</h2>
              </div>
            </div>

            <div className="form-grid">
              <label>
                <span>Source mode</span>
                <select value={sourceDraft.mode} onChange={(event) => editSourceDraft((draft) => ({ ...draft, mode: event.target.value }))}>
                  <option value="simulation">Simulation</option>
                  <option value="external">External HTTP</option>
                  <option value="hybrid">Hybrid</option>
                </select>
              </label>

              <label>
                <span>Polling interval (ms)</span>
                <input type="number" value={sourceDraft.pollingIntervalMs} onChange={(event) => editSourceDraft((draft) => ({ ...draft, pollingIntervalMs: Number(event.target.value) }))} />
              </label>
            </div>

            <label className="full-width">
              <span>HTTP endpoint</span>
              <input type="url" value={sourceDraft.endpoint} placeholder="https://example.com/microgrid.json" onChange={(event) => editSourceDraft((draft) => ({ ...draft, endpoint: event.target.value }))} />
            </label>

            <button className="primary wide" onClick={() => void saveSource()}>
              <Cable size={16} />
              Persist source configuration
            </button>

            <div className="diagnostics">
              <h3>Source status</h3>
              <div className="diagnostic-row"><span>Name</span><strong>{snapshot.dataSource.name}</strong></div>
              <div className="diagnostic-row"><span>State</span><strong>{snapshot.dataSource.connectionState}</strong></div>
              <div className="diagnostic-row"><span>Latency</span><strong>{snapshot.dataSource.lastLatencyMs ? `${snapshot.dataSource.lastLatencyMs} ms` : 'n/a'}</strong></div>
              <div className="diagnostic-row"><span>Last error</span><strong>{snapshot.dataSource.lastError || 'none'}</strong></div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="panel-kicker">Persistence</span>
                <h2>Recent simulation runs</h2>
              </div>
            </div>
            <div className="run-list">
              {runs.map((run) => (
                <div key={run.id} className="run-row">
                  <div>
                    <strong>{run.sourceMode}</strong>
                    <span>{new Date(run.startedAt).toLocaleString()}</span>
                  </div>
                  <span className={`pill pill-${run.status}`}>{run.status}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </section>
    </main>
  );
}

export default App;
