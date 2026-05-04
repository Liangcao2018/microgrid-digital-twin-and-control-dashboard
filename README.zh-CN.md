[English](README.md) | **中文**

# Microgrid Digital Twin

微电网数字孪生与控制平台,基于 `React + Express + Socket.IO + Prisma + PostgreSQL` 的前后端分离实现。项目支持两类数据源:

- 内置仿真源:后端驱动 PV、风机、BESS、柴油机、负载和控制器闭环仿真
- 外部 HTTP JSON 源:通过轮询外部接口接入真实点位,并映射到统一状态模型

## 架构

```text
microgrid-digital-twin/
├── frontend/   React 19 + Vite + Recharts 可视化前端
├── backend/    Express + Socket.IO + Prisma API / 实时流 / 持久化
├── shared/     共享类型、设备模型、控制器、微电网引擎
└── package.json
```

## 当前能力

- 多设备建模:`PV`、`Wind`、`BESS`、`Diesel`、`Grid`、建筑/CCG/EV 负载
- 多控制策略:`PID`、`Adaptive PID`、`MPC`、`RL`、`Droop`、`Fuzzy`、`Hysteresis`
- 实时总览:发电、负载、电网交换、SOC、可再生占比、成本、碳排
- 拓扑可视化:SVG 拓扑图,支持节点拖拽和布局保存
- 历史趋势:功率、SOC、成本、碳排的实时/历史图表(实时图叠加 PV / Wind / Diesel 单源虚线)
- 数据持久化:Telemetry、Run、控制配置、拓扑布局、数据源配置写入 Postgres
- 外部接入:支持标准 JSON 契约,也支持通过 `fieldMap` 映射任意 HTTP JSON 结构
- 引导式 demo:masthead 右上 **Run demo** 按钮,~105 秒走完云层、算法对比(20s/算法)、目标扫掠三阶段;banner 内嵌实时 ticker(辐照度/PV/Wind/Diesel/Algorithm/Goal),算法切换时 diagnostics 标题脉冲高亮

## 快速开始

详细步骤见 [HOW_TO_RUN.md](HOW_TO_RUN.md)。

### 前置要求

- Node.js 18+
- PostgreSQL 14+
- npm

### 1. 安装依赖

```bash
npm install
```

### 2. 配置后端环境变量

```bash
cp backend/.env.example backend/.env
```

按本机 Postgres 用户/密码改 `DATABASE_URL`。macOS Homebrew 安装通常没有 `postgres` 用户,可以用当前系统用户:

```env
DATABASE_URL="postgresql://$(whoami)@localhost:5432/microgrid_digital_twin?schema=public"
PORT=3001
FRONTEND_URL="http://localhost:4173"
```

### 3. 初始化数据库

```bash
createdb microgrid_digital_twin
cd backend
npx prisma migrate dev --name init
npm run db:seed
cd ..
```

### 4. 启动开发环境

```bash
npm run dev
```

默认地址:

- 前端:`http://127.0.0.1:4173`(Vite `strictPort`)
- 后端:`http://127.0.0.1:3001`
- 系统快照:`http://127.0.0.1:3001/api/system/snapshot`

### 5. 生产构建

```bash
npm run build
```

## 数据模型

Postgres 中当前包含这些核心表:

- `TelemetryPoint`
- `SimulationRun`
- `ControlProfile`
- `TopologyLayout`
- `DataSource`
- `SystemConfig`

## REST API

### 系统与历史

- `GET /api/system/snapshot`
- `GET /api/system/history?limit=160`
- `GET /api/system/runs?limit=8`
- `GET /api/system/export.csv?limit=720`

### 仿真控制

- `POST /api/simulation/start`
- `POST /api/simulation/stop`
- `POST /api/simulation/reset`

### 运行参数

- `PATCH /api/control/weather`
- `PATCH /api/control/settings`
- `PATCH /api/control/load`
- `PATCH /api/control/device`
- `PATCH /api/control/bess`
- `PATCH /api/control/controller`

### 配置持久化

- `GET /api/topology`
- `PUT /api/topology`
- `GET /api/data-source`
- `PUT /api/data-source`

## WebSocket 事件

### 客户端 → 服务端

- `simulation:start`
- `simulation:stop`
- `simulation:reset`
- `control:setWeather`
- `control:setBessMode`
- `control:toggleDevice`
- `control:setLoad`
- `control:setController`

### 服务端 → 客户端

- `simulation:state`
- `data:history`
- `simulation:alert`

## 外部 HTTP JSON 接入

后端优先接受下面这类标准结构:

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

如果外部接口不是这个结构,可以在 `DataSource.fieldMap` 里映射字段路径,例如:

- `weather.irradiance → payload.site.weather.solar`
- `loads.buildingLoad → payload.meters.building_kw`
- `devices.bessSoc → payload.storage.soc`

## 前端说明

页面分为三列:

- **左**:Run control(仿真启停/重置/CSV)、Inputs(天气和负载滑块)、Controller(算法/目标/参数,**Save controller profile** 才会下发)
- **中**:Assets(DER 开关、BESS 模式)、Realtime(发电/负载/电网/SOC + PV / Wind / Diesel 虚线)、Operations(成本/碳排面积图)
- **右**:Topology(可拖拽节点,Save layout 落库)、Ingestion(数据源配置)、Persistence(最近运行)

如需对接单独部署的后端,可在前端 `.env` 中配置:

```env
VITE_API_BASE=http://localhost:3001
VITE_SOCKET_URL=http://localhost:3001
```

## 成本与碳排算法

- **Cost ($/h)** = `max(grid_import, 0) × tiered_price` + `diesel × 0.23` + `|bess| × 0.035`
  - 电价档位:负载 ≥ 165 kW → $0.24/kWh,≥ 120 kW → $0.18/kWh,否则 $0.11/kWh
  - 反送电网截 0,不计负成本
- **Carbon (kg/h)** = `max(grid_import, 0) × grid_carbon` + `diesel × 0.78`
  - simulation 模式 grid_carbon = 0.37 kg/kWh,external 模式 0.42 kg/kWh
  - PV / Wind / BESS 不参与碳排

## 验证状态

构建已验证:

```bash
npm run build --workspace=shared
npm run build --workspace=backend
npm run build --workspace=frontend
npm run build
```

## 注意事项

- 仓库里如果存在旧的 `backend/prisma/dev.db`,那是历史 SQLite 遗留文件;当前实现以 Postgres schema 为准
- `frontend` 产物目前有一个较大的打包 chunk 警告,不影响功能和构建成功
- `backend/src/services/simulation.ts` 中所有写到 Prisma JSON 列的具名 type 通过 `asJson` 辅助函数 cast 成 `Prisma.InputJsonValue`,绕过 Prisma 对带 index signature 的强校验
