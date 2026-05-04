**English** | [中文](README.zh-CN.md)

# Microgrid Digital Twin

A microgrid digital twin and control platform built on a `React + Express + Socket.IO + Prisma + PostgreSQL` stack with a clean frontend/backend split. Two data sources are supported:

- **Built-in simulation** — the backend drives a closed-loop simulation of PV arrays, a wind turbine, a BESS, a diesel generator, loads, and the controller.
- **External HTTP JSON** — poll a real-world endpoint and map its readings into the unified state model.

## Architecture

```text
microgrid-digital-twin/
├── frontend/   React 19 + Vite + Recharts visualization
├── backend/    Express + Socket.IO + Prisma — REST API, real-time stream, persistence
├── shared/     Shared types, device models, controllers, microgrid engine
└── package.json
```

## Capabilities

- **Device modeling**: `PV`, `Wind`, `BESS`, `Diesel`, `Grid`, plus building / CCG / EV loads
- **Control strategies**: `PID`, `Adaptive PID`, `MPC`, `RL`, `Droop`, `Fuzzy`, `Hysteresis`
- **Live overview**: generation, load, grid exchange, SOC, renewable share, cost, and carbon
- **Topology canvas**: SVG topology with draggable buses and persisted layouts
- **Trends**: realtime + historical charts for power, SOC, cost, and carbon (the realtime chart overlays per-source dashed lines for PV / Wind / Diesel)
- **Persistence**: telemetry, runs, controller profiles, topology layouts, and data-source configs all written to Postgres
- **External ingestion**: accepts a standard JSON shape, or remap arbitrary HTTP JSON via `DataSource.fieldMap`
- **Guided demo**: the **Run demo** button on the masthead walks a ~105-second tour — cloud roll-in, controller showdown (20 s per algorithm), and goal sweep. The banner embeds a live ticker (irradiance / PV / Wind / Diesel / Algorithm / Goal), and the diagnostics title pulses each time the algorithm switches.

## Quick start

See [HOW_TO_RUN.md](HOW_TO_RUN.md) for the full step-by-step guide.

### Prerequisites

- Node.js 18+
- PostgreSQL 14+
- npm

### 1. Install dependencies

```bash
npm install
```

### 2. Configure backend env

```bash
cp backend/.env.example backend/.env
```

Edit `DATABASE_URL` to match your local Postgres user. macOS Homebrew installs typically have no `postgres` role — use your system user instead:

```env
DATABASE_URL="postgresql://$(whoami)@localhost:5432/microgrid_digital_twin?schema=public"
PORT=3001
FRONTEND_URL="http://localhost:4173"
```

### 3. Initialize the database

```bash
createdb microgrid_digital_twin
cd backend
npx prisma migrate dev --name init
npm run db:seed
cd ..
```

### 4. Start the dev environment

```bash
npm run dev
```

Default URLs:

- Frontend: `http://127.0.0.1:4173` (Vite `strictPort`)
- Backend:  `http://127.0.0.1:3001`
- Snapshot: `http://127.0.0.1:3001/api/system/snapshot`

### 5. Production build

```bash
npm run build
```

## Data model

Core Postgres tables:

- `TelemetryPoint`
- `SimulationRun`
- `ControlProfile`
- `TopologyLayout`
- `DataSource`
- `SystemConfig`

## REST API

### System and history

- `GET /api/system/snapshot`
- `GET /api/system/history?limit=160`
- `GET /api/system/runs?limit=8`
- `GET /api/system/export.csv?limit=720`

### Simulation control

- `POST /api/simulation/start`
- `POST /api/simulation/stop`
- `POST /api/simulation/reset`

### Runtime parameters

- `PATCH /api/control/weather`
- `PATCH /api/control/settings`
- `PATCH /api/control/load`
- `PATCH /api/control/device`
- `PATCH /api/control/bess`
- `PATCH /api/control/controller`

### Configuration persistence

- `GET /api/topology`
- `PUT /api/topology`
- `GET /api/data-source`
- `PUT /api/data-source`

## WebSocket events

### Client → server

- `simulation:start`
- `simulation:stop`
- `simulation:reset`
- `control:setWeather`
- `control:setBessMode`
- `control:toggleDevice`
- `control:setLoad`
- `control:setController`

### Server → client

- `simulation:state`
- `data:history`
- `simulation:alert`

## External HTTP JSON ingestion

The backend accepts this canonical shape first:

```json
{
  "timestamp": "2026-05-02T12:00:00Z",
  "weather": {
    "irradiance": 720,
    "windSpeed": 6.4,
    "temperature": 23,
    "cloudCover": 0.18
  },
  "loads": {
    "building": 84,
    "ccg": 31,
    "ev": 19
  },
  "generation": {
    "pv1": 26,
    "pv2": 24,
    "wind": 18,
    "diesel": 0
  },
  "storage": {
    "bessPower": -8,
    "bessSoc": 0.63
  },
  "grid": {
    "power": 11
  }
}
```

If the upstream API has a different layout, remap field paths inside `DataSource.fieldMap`, e.g.:

- `weather.irradiance → payload.site.weather.solar`
- `loads.buildingLoad → payload.meters.building_kw`
- `devices.bessSoc → payload.storage.soc`

## Frontend layout

The page is split into three columns:

- **Left** — Run control (start/stop/reset/CSV), Inputs (weather and load sliders), Controller (algorithm / goal / params; changes are a draft until **Save controller profile**)
- **Center** — Assets (DER toggles, BESS mode), Realtime (generation/load/grid/SOC + dashed PV / Wind / Diesel lines), Operations (cost & carbon area chart)
- **Right** — Topology (drag buses, **Save layout** persists), Ingestion (data-source config), Persistence (recent runs)

To point the frontend at a remote backend, set in `frontend/.env`:

```env
VITE_API_BASE=http://localhost:3001
VITE_SOCKET_URL=http://localhost:3001
```

## Cost and carbon formulas

- **Cost ($/h)** = `max(grid_import, 0) × tiered_price` + `diesel × 0.23` + `|bess| × 0.035`
  - Tier: load ≥ 165 kW → $0.24/kWh, ≥ 120 kW → $0.18/kWh, else $0.11/kWh
  - Reverse export to the grid is clipped to zero — no negative cost is credited
- **Carbon (kg/h)** = `max(grid_import, 0) × grid_carbon` + `diesel × 0.78`
  - `grid_carbon` = 0.37 kg/kWh in simulation mode, 0.42 kg/kWh in external mode
  - PV / Wind / BESS contribute zero carbon

## Verified builds

```bash
npm run build --workspace=shared
npm run build --workspace=backend
npm run build --workspace=frontend
npm run build
```

## Notes

- Any leftover `backend/prisma/dev.db` is a historical SQLite artifact; the current implementation uses the Postgres schema only.
- The frontend bundle currently emits a chunk-size warning above 500 kB. It is non-fatal and does not affect the build.
- `backend/src/services/simulation.ts` writes named domain types to Prisma JSON columns through an `asJson` helper that casts to `Prisma.InputJsonValue` — this works around Prisma's strict requirement for an index signature on JSON-input objects.
