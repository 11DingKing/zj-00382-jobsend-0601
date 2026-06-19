const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

const errorHandler = require("./middleware/errorHandler");
const districtsRouter = require("./routes/districts");
const workersRouter = require("./routes/workers");
const ordersRouter = require("./routes/orders");
const dispatchRouter = require("./routes/dispatch");
const statisticsRouter = require("./routes/statistics");

const PORT = process.env.PORT || 3000;
const dataDir = path.join(__dirname, "..", "data");
const dbPath = path.join(dataDir, "dispatch.db");

function ensureDbExists() {
  if (!fs.existsSync(dbPath)) {
    console.log("Database not found, initializing...");
    require("./db/init");
  }
}

const app = express();

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

app.get("/health", (req, res) => {
  res.json({
    code: 0,
    status: "ok",
    service: "housekeeping-dispatch-backend",
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (req, res) => {
  res.json({
    code: 0,
    name: "家政派单后端服务",
    endpoints: {
      health: "/health",
      districts: {
        list: "GET /districts",
        detail: "GET /districts/:id",
        create: "POST /districts",
      },
      workers: {
        list: "GET /workers",
        detail: "GET /workers/:id",
        create: "POST /workers",
        update: "PUT /workers/:id",
      },
      orders: {
        create: "POST /orders (居民下单)",
        list: "GET /orders?status=&district_id=&worker_id=",
        detail: "GET /orders/:id",
        cancel: "PATCH /orders/:id/cancel",
        start_service: "POST /orders/:id/start-service (开始上门服务)",
        complete_service:
          "POST /orders/:id/complete-service (结束服务并记录时长)",
      },
      dispatch: {
        candidates:
          "GET /dispatch/orders/:orderId/candidates (按片区+技能+饱和度排候选)",
        dispatch:
          "POST /dispatch/orders/:orderId/dispatch {worker_id?} (派单/自动派下一位)",
        respond:
          "POST /dispatch/orders/:orderId/respond {worker_id, action: accept|reject} (家政人员接单/拒单)",
        redispatch:
          "POST /dispatch/orders/:orderId/redispatch (手动转派下一位)",
        process_timeouts:
          "POST /dispatch/process-timeouts (批量处理超时未响应自动转派)",
        records: "GET /dispatch/records?order_id=&worker_id=",
        collisions: "GET /dispatch/collisions (撞单拦截记录)",
        worker_active: "GET /dispatch/workers/:workerId/active-orders",
      },
      statistics: {
        overview:
          "GET /statistics/overview (总体数据：接单率、派单耗时、撞单拦截)",
        districts: "GET /statistics/districts (各片区订单量、接单率)",
        workers: "GET /statistics/workers (家政人员绩效)",
      },
    },
    order_statuses: [
      "pending_dispatch",
      "dispatched",
      "accepted",
      "in_service",
      "completed",
      "cancelled",
      "redispatched",
    ],
  });
});

app.use("/districts", districtsRouter);
app.use("/workers", workersRouter);
app.use("/orders", ordersRouter);
app.use("/dispatch", dispatchRouter);
app.use("/statistics", statisticsRouter);

app.use((req, res) => {
  res.status(404).json({
    code: 404,
    error: "NOT_FOUND",
    path: req.path,
  });
});

app.use(errorHandler);

ensureDbExists();

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n家政派单后端服务已启动: http://localhost:${PORT}`);
    console.log(`健康检查: http://localhost:${PORT}/health`);
    console.log(`API 说明: http://localhost:${PORT}/`);
    console.log(
      `\n订单状态流转: pending_dispatch → dispatched → accepted → in_service → completed`,
    );
    console.log(`                                  ↓              ↓`);
    console.log(`                            redispatched    cancelled\n`);
  });
}

module.exports = app;
