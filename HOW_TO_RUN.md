# How to Run

零到能在浏览器里看到 dashboard 的最短路径。已在 macOS / Node 25 / Postgres 16 验证。

---

## 1. 前置环境

| 依赖 | 推荐版本 | 备注 |
|---|---|---|
| Node.js | 18+ (实测 25 OK) | `node -v` |
| npm | 9+ (随 Node 装) | workspace 模式,装在根目录就行 |
| PostgreSQL | 14+ | 本机起一个就够 |

确认 Postgres 在跑:

```bash
pg_isready -h localhost -p 5432
# localhost:5432 - accepting connections
```

---

## 2. 拉依赖

仓库根目录(不要进 `frontend/` `backend/` `shared/`):

```bash
npm install
```

会把 `frontend` `backend` `shared` 三个 workspace 的依赖一次装好。

---

## 3. 配后端环境变量

```bash
cp backend/.env.example backend/.env
```

打开 `backend/.env`,把 `DATABASE_URL` 改成你本机能连上的 Postgres URL。常见两种:

```env
# A. 用默认 postgres 用户(README 默认)
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/microgrid_digital_twin?schema=public"

# B. macOS Homebrew 默认安装,通常没有 postgres 用户,用当前系统用户即可
DATABASE_URL="postgresql://$(whoami)@localhost:5432/microgrid_digital_twin?schema=public"

PORT=3001
FRONTEND_URL="http://localhost:4173"
```

> ⚠️ 注意 `FRONTEND_URL` 写 **4173**,不是 README 里的 5173。Vite 在 `frontend/vite.config.ts` 写死了 `port: 4173, strictPort: true`。

---

## 4. 建库 + 跑 migration + seed

第一次必须做这一步:

```bash
# 建一个空库
createdb microgrid_digital_twin

# 跑 Prisma migration + 初始化数据
cd backend
npx prisma migrate dev --name init
npm run db:seed
cd ..
```

Seed 会写入 4 张默认配置:
- `Default NRC Layout` —— 拓扑布局
- `Default Balance Controller` —— 控制器配置
- 默认 DataSource (simulation 模式)
- 默认 SystemConfig

后续 schema 改动只用:

```bash
npm run db:migrate
npm run db:seed
```

---

## 5. 起 dev 服务

仓库根目录一条命令搞定三个进程:

```bash
npm run dev
```

底层是 `concurrently`,并发跑:

| Worker | 命令 | 作用 |
|---|---|---|
| `[0]` | `tsc --watch` (shared) | 共享类型/模型实时重编译 |
| `[1]` | `tsx watch src/index.ts` (backend) | Express + Socket.IO + Prisma |
| `[2]` | `vite` (frontend) | React dev server |

启动成功的标志(日志里这几行都要出现):

```
[1] [backend] listening on http://127.0.0.1:3001
[2]   ➜  Local:   http://127.0.0.1:4173/
[0] Found 0 errors. Watching for file changes.
```

---

## 6. 打开浏览器

| URL | 是什么 |
|---|---|
| **http://127.0.0.1:4173** | 前端 dashboard,主入口 |
| http://127.0.0.1:3001/api/system/snapshot | 后端 REST,正常会返回 `{"success":true, ...}` |
| http://127.0.0.1:3001/socket.io/ | Socket.IO 路径(有 400 是正常的,不是浏览器直接打的) |

---

## 7. 常用操作

### 一键 demo(最快验证整套链路)

masthead 右上角的 **Run demo** 按钮 —— 70 秒走完一遍:
1. Cloud roll-in:辐照度 800 → 80 W/m²
2. PID → MPC → RL 同一工况切换
3. balance → economic → carbon 同一控制器三种目标

### 手动玩

- **左栏**:启停仿真、天气滑杆、DER 开关、BESS 模式
- **中栏**:Algorithm/Goal 下拉 + 参数表单(改完要点 **Save controller profile** 才会下发到后端,这是个 draft)
- **右栏**:拓扑图(节点可拖拽 → Save layout 落库)、数据源切换、最近运行历史

### 导历史 CSV

```
http://127.0.0.1:3001/api/system/export.csv?limit=720
```

---

## 8. 生产构建

```bash
npm run build
```

会按顺序构建 `shared → backend → frontend`,产物分别放在各自 `dist/`。

跑生产后端:

```bash
node backend/dist/index.js
```

前端是纯静态产物 (`frontend/dist/`),用任何静态服务器/CDN 托管就行。

---

## 9. 常见问题

**`Can't reach database server`**
→ Postgres 没起 / `.env` 里 `DATABASE_URL` 用户名密码不对。先 `pg_isready`,再用 `psql "<DATABASE_URL>"` 直接试连。

**`Port 4173 is already in use`**
→ Vite 设了 `strictPort: true`,占用就直接报错不会换端口。`lsof -i :4173` 找到旧进程 kill 掉,或者改 `frontend/vite.config.ts` 里的端口。

**前端能开但数据空白 / `/api/...` 404**
→ 后端没起来。看 `npm run dev` 日志里 `[1]` 那一栏。常见原因是 Prisma client 没生成,手动跑一下:

```bash
cd backend && npx prisma generate
```

**`shared` 改了但前后端没刷新**
→ `tsc --watch` 写到 `shared/dist/`,前后端会从那读。如果改了文件但 `Found 0 errors` 没刷,看 `[0]` 是不是还活着;实在不行 `Ctrl+C` 重启 `npm run dev`。

**仓库里有 `backend/prisma/dev.db`**
→ 历史 SQLite 遗留,**忽略它**,当前实现以 Postgres schema 为准。

---

## 10. 关停

`Ctrl+C` 杀掉 `npm run dev` 的前台进程即可,`concurrently` 会把三个子进程一起回收。

确认干净:

```bash
lsof -i :3001 -i :4173
# 应该没有输出
```
