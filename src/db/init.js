const db = require("./connection");
const { v4: uuidv4 } = require("uuid");

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS districts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      latitude REAL NOT NULL DEFAULT 0,
      longitude REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      district_id TEXT NOT NULL,
      skills TEXT NOT NULL,
      max_concurrent INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'on_duty',
      FOREIGN KEY (district_id) REFERENCES districts(id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      order_no TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      district_id TEXT NOT NULL,
      service_type TEXT NOT NULL,
      address TEXT NOT NULL,
      expected_start_time TEXT NOT NULL,
      service_duration_minutes INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_dispatch',
      assigned_worker_id TEXT,
      accepted_at TEXT,
      service_started_at TEXT,
      service_ended_at TEXT,
      actual_duration_minutes INTEGER,
      created_at TEXT NOT NULL,
      dispatched_at TEXT,
      completed_at TEXT,
      cancelled_at TEXT,
      redispatched_count INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (district_id) REFERENCES districts(id),
      FOREIGN KEY (assigned_worker_id) REFERENCES workers(id)
    );

    CREATE TABLE IF NOT EXISTS dispatch_records (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      dispatched_at TEXT NOT NULL,
      responded_at TEXT,
      response_status TEXT,
      is_timeout INTEGER NOT NULL DEFAULT 0,
      is_cross_district INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (worker_id) REFERENCES workers(id)
    );

    CREATE TABLE IF NOT EXISTS collision_records (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      collision_reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (worker_id) REFERENCES workers(id)
    );

    CREATE TABLE IF NOT EXISTS manual_interventions (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      intervention_type TEXT NOT NULL,
      dispatcher_name TEXT,
      reason TEXT NOT NULL,
      before_worker_id TEXT,
      after_worker_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (before_worker_id) REFERENCES workers(id),
      FOREIGN KEY (after_worker_id) REFERENCES workers(id)
    );

    CREATE TABLE IF NOT EXISTS skipped_workers (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      intervention_id TEXT NOT NULL,
      skip_reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (worker_id) REFERENCES workers(id),
      FOREIGN KEY (intervention_id) REFERENCES manual_interventions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_orders_district ON orders(district_id);
    CREATE INDEX IF NOT EXISTS idx_orders_worker ON orders(assigned_worker_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_dispatch_order ON dispatch_records(order_id);
    CREATE INDEX IF NOT EXISTS idx_workers_district ON workers(district_id);
    CREATE INDEX IF NOT EXISTS idx_collision_order ON collision_records(order_id);
    CREATE INDEX IF NOT EXISTS idx_collision_worker ON collision_records(worker_id);
    CREATE INDEX IF NOT EXISTS idx_manual_intervention_order ON manual_interventions(order_id);
    CREATE INDEX IF NOT EXISTS idx_manual_intervention_type ON manual_interventions(intervention_type);
    CREATE INDEX IF NOT EXISTS idx_skipped_workers_order ON skipped_workers(order_id);
    CREATE INDEX IF NOT EXISTS idx_skipped_workers_worker ON skipped_workers(worker_id);
    CREATE INDEX IF NOT EXISTS idx_skipped_workers_intervention ON skipped_workers(intervention_id);
  `);
  console.log("Tables created successfully.");
}

function addColumnsIfNotExist() {
  const cols = db
    .prepare("PRAGMA table_info(orders)")
    .all()
    .map((c) => c.name);
  if (!cols.includes("has_manual_intervention")) {
    db.exec(
      "ALTER TABLE orders ADD COLUMN has_manual_intervention INTEGER NOT NULL DEFAULT 0",
    );
    console.log("Added column: orders.has_manual_intervention");
  }
  if (!cols.includes("first_intervention_at")) {
    db.exec("ALTER TABLE orders ADD COLUMN first_intervention_at TEXT");
    console.log("Added column: orders.first_intervention_at");
  }

  const drCols = db
    .prepare("PRAGMA table_info(dispatch_records)")
    .all()
    .map((c) => c.name);
  if (!drCols.includes("is_manual_dispatch")) {
    db.exec(
      "ALTER TABLE dispatch_records ADD COLUMN is_manual_dispatch INTEGER NOT NULL DEFAULT 0",
    );
    console.log("Added column: dispatch_records.is_manual_dispatch");
  }
  if (!drCols.includes("intervention_id")) {
    db.exec("ALTER TABLE dispatch_records ADD COLUMN intervention_id TEXT");
    console.log("Added column: dispatch_records.intervention_id");
  }
  if (!drCols.includes("round_number")) {
    db.exec(
      "ALTER TABLE dispatch_records ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1",
    );
    console.log("Added column: dispatch_records.round_number");
  }
  if (!drCols.includes("is_active")) {
    db.exec(
      "ALTER TABLE dispatch_records ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1",
    );
    console.log("Added column: dispatch_records.is_active");
  }
  if (!drCols.includes("rejection_reason")) {
    db.exec("ALTER TABLE dispatch_records ADD COLUMN rejection_reason TEXT");
    console.log("Added column: dispatch_records.rejection_reason");
  }
  if (!drCols.includes("is_success")) {
    db.exec(
      "ALTER TABLE dispatch_records ADD COLUMN is_success INTEGER NOT NULL DEFAULT 0",
    );
    console.log("Added column: dispatch_records.is_success");
  }
  console.log("Column migration complete.");
}

const DISTRICT_COORDS = {
  朝阳区: { lat: 39.9219, lng: 116.4436 },
  海淀区: { lat: 39.959, lng: 116.298 },
  西城区: { lat: 39.9123, lng: 116.366 },
  东城区: { lat: 39.9283, lng: 116.416 },
  丰台区: { lat: 39.857, lng: 116.287 },
  石景山区: { lat: 39.907, lng: 116.223 },
  通州区: { lat: 39.909, lng: 116.657 },
};

function seedData() {
  const now = new Date().toISOString();
  const in30m = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const in1h = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const in1h30m = new Date(Date.now() + 90 * 60 * 1000).toISOString();
  const in2h = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const in2h30m = new Date(Date.now() + 150 * 60 * 1000).toISOString();
  const in3h = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
  const in4h = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const in5h = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
  const ago30m = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const ago1h = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const ago1h30m = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  const ago2h = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const ago3h = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();

  const districtIds = {};
  const districtNames = [
    "朝阳区",
    "海淀区",
    "西城区",
    "东城区",
    "丰台区",
    "石景山区",
    "通州区",
  ];
  const districtStmt = db.prepare(
    "INSERT OR IGNORE INTO districts (id, name, latitude, longitude) VALUES (?, ?, ?, ?)",
  );
  districtNames.forEach((name) => {
    const id = uuidv4();
    const coords = DISTRICT_COORDS[name] || { lat: 39.9, lng: 116.4 };
    districtStmt.run(id, name, coords.lat, coords.lng);
    const saved = db
      .prepare("SELECT id FROM districts WHERE name = ?")
      .get(name);
    districtIds[name] = saved.id;
  });
  console.log("Districts seeded with coordinates.");

  const workersData = [
    {
      name: "张阿姨",
      phone: "13800000001",
      district: "朝阳区",
      skills: ["日常保洁", "深度保洁"],
      max: 3,
    },
    {
      name: "李阿姨",
      phone: "13800000002",
      district: "朝阳区",
      skills: ["日常保洁", "做饭"],
      max: 2,
    },
    {
      name: "王阿姨",
      phone: "13800000003",
      district: "朝阳区",
      skills: ["深度保洁", "家电清洗"],
      max: 3,
    },
    {
      name: "赵阿姨",
      phone: "13800000004",
      district: "海淀区",
      skills: ["日常保洁", "深度保洁", "做饭"],
      max: 3,
    },
    {
      name: "孙阿姨",
      phone: "13800000005",
      district: "海淀区",
      skills: ["老人陪护", "做饭"],
      max: 2,
    },
    {
      name: "周阿姨",
      phone: "13800000006",
      district: "海淀区",
      skills: ["家电清洗", "深度保洁"],
      max: 3,
    },
    {
      name: "吴阿姨",
      phone: "13800000007",
      district: "西城区",
      skills: ["日常保洁", "做饭"],
      max: 2,
    },
    {
      name: "郑阿姨",
      phone: "13800000008",
      district: "西城区",
      skills: ["日常保洁", "深度保洁"],
      max: 3,
    },
    {
      name: "冯阿姨",
      phone: "13800000009",
      district: "东城区",
      skills: ["日常保洁", "老人陪护"],
      max: 3,
    },
    {
      name: "陈阿姨",
      phone: "13800000010",
      district: "丰台区",
      skills: ["日常保洁", "家电清洗", "做饭"],
      max: 3,
    },
    {
      name: "褚阿姨",
      phone: "13800000011",
      district: "丰台区",
      skills: ["深度保洁", "日常保洁"],
      max: 2,
    },
    {
      name: "卫阿姨",
      phone: "13800000012",
      district: "石景山区",
      skills: ["日常保洁", "深度保洁"],
      max: 3,
    },
    {
      name: "蒋阿姨",
      phone: "13800000013",
      district: "石景山区",
      skills: ["家电清洗", "做饭"],
      max: 2,
    },
    {
      name: "沈阿姨",
      phone: "13800000014",
      district: "通州区",
      skills: ["日常保洁", "老人陪护"],
      max: 3,
    },
    {
      name: "韩阿姨",
      phone: "13800000015",
      district: "通州区",
      skills: ["深度保洁", "日常保洁", "做饭"],
      max: 3,
    },
    {
      name: "杨阿姨",
      phone: "13800000016",
      district: "朝阳区",
      skills: ["老人陪护", "做饭"],
      max: 2,
    },
    {
      name: "朱阿姨",
      phone: "13800000017",
      district: "东城区",
      skills: ["深度保洁", "家电清洗"],
      max: 3,
    },
    {
      name: "秦阿姨",
      phone: "13800000018",
      district: "西城区",
      skills: ["老人陪护", "日常保洁"],
      max: 2,
    },
  ];

  const workerIds = {};
  const workerStmt = db.prepare(`
    INSERT OR IGNORE INTO workers (id, name, phone, district_id, skills, max_concurrent, status)
    VALUES (?, ?, ?, ?, ?, ?, 'on_duty')
  `);
  workersData.forEach((w) => {
    const id = uuidv4();
    workerStmt.run(
      id,
      w.name,
      w.phone,
      districtIds[w.district],
      JSON.stringify(w.skills),
      w.max,
    );
    const saved = db
      .prepare("SELECT id FROM workers WHERE phone = ?")
      .get(w.phone);
    workerIds[w.name] = saved.id;
  });
  console.log("Workers seeded (18 workers across 7 districts).");

  const orderStmt = db.prepare(`
    INSERT OR IGNORE INTO orders (id, order_no, customer_name, customer_phone, district_id,
      service_type, address, expected_start_time, service_duration_minutes, status,
      assigned_worker_id, accepted_at, service_started_at, service_ended_at,
      actual_duration_minutes, created_at, dispatched_at, completed_at, cancelled_at, redispatched_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const ordersData = [
    {
      order_no: "ORD20260620001",
      customer: "刘先生",
      phone: "13900000001",
      district: "朝阳区",
      service: "日常保洁",
      address: "望京SOHO T1 1201",
      start: ago2h,
      duration: 120,
      status: "completed",
      worker: "张阿姨",
      created: ago3h,
      dispatched: ago3h,
      accepted: ago3h,
      started: ago2h,
      ended: ago30m,
      actual: 90,
      completed: ago30m,
    },
    {
      order_no: "ORD20260620002",
      customer: "陈女士",
      phone: "13900000002",
      district: "朝阳区",
      service: "深度保洁",
      address: "国贸大厦 A座 2508",
      start: in2h,
      duration: 240,
      status: "in_service",
      worker: "王阿姨",
      created: ago1h,
      dispatched: ago1h,
      accepted: ago1h,
      started: ago30m,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620003",
      customer: "王先生",
      phone: "13900000003",
      district: "海淀区",
      service: "做饭",
      address: "中关村软件园 8号楼",
      start: in3h,
      duration: 90,
      status: "accepted",
      worker: "赵阿姨",
      created: ago30m,
      dispatched: ago30m,
      accepted: ago30m,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620004",
      customer: "赵女士",
      phone: "13900000004",
      district: "海淀区",
      service: "日常保洁",
      address: "五道口华清嘉园 3-2-501",
      start: in4h,
      duration: 120,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620005",
      customer: "孙先生",
      phone: "13900000005",
      district: "西城区",
      service: "深度保洁",
      address: "金融街 金融中心 B座 1802",
      start: in2h,
      duration: 180,
      status: "dispatched",
      worker: "郑阿姨",
      created: ago30m,
      dispatched: ago30m,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620006",
      customer: "周女士",
      phone: "13900000006",
      district: "东城区",
      service: "老人陪护",
      address: "东直门南大街 1号 3-1-101",
      start: in3h,
      duration: 240,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620007",
      customer: "吴先生",
      phone: "13900000007",
      district: "丰台区",
      service: "家电清洗",
      address: "方庄芳古园 1区 5号楼",
      start: in1h,
      duration: 120,
      status: "redispatched",
      worker: "陈阿姨",
      created: ago1h,
      dispatched: ago30m,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620008",
      customer: "郑女士",
      phone: "13900000008",
      district: "西城区",
      service: "日常保洁",
      address: "西单大悦城 写字楼 905",
      start: in4h,
      duration: 90,
      status: "cancelled",
      worker: null,
      created: ago2h,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620009",
      customer: "冯先生",
      phone: "13900000009",
      district: "石景山区",
      service: "日常保洁",
      address: "石景山万达广场 C座 1503",
      start: in2h,
      duration: 120,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620010",
      customer: "陈女士",
      phone: "13900000010",
      district: "通州区",
      service: "老人陪护",
      address: "通州北苑 万达华府 2-1-1802",
      start: in3h,
      duration: 180,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620011",
      customer: "褚先生",
      phone: "13900000011",
      district: "石景山区",
      service: "深度保洁",
      address: "八角游乐园 融景城 5-3-901",
      start: in30m,
      duration: 180,
      status: "dispatched",
      worker: "卫阿姨",
      created: ago1h,
      dispatched: ago30m,
      accepted: ago30m,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620012",
      customer: "卫女士",
      phone: "13900000012",
      district: "通州区",
      service: "日常保洁",
      address: "运河商务区 保利大都汇 A座 2201",
      start: in1h30m,
      duration: 120,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620013",
      customer: "蒋先生",
      phone: "13900000013",
      district: "朝阳区",
      service: "日常保洁",
      address: "三里屯太古里 北区 N8-30",
      start: in2h,
      duration: 90,
      status: "accepted",
      worker: "李阿姨",
      created: ago2h,
      dispatched: ago1h30m,
      accepted: ago1h,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620014",
      customer: "沈女士",
      phone: "13900000014",
      district: "东城区",
      service: "家电清洗",
      address: "王府井 东方广场 W3 办公楼 805",
      start: in2h30m,
      duration: 120,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620015",
      customer: "韩先生",
      phone: "13900000015",
      district: "朝阳区",
      service: "日常保洁",
      address: "CBD 国贸三期 B座 5601",
      start: in2h,
      duration: 120,
      status: "dispatched",
      worker: "张阿姨",
      created: ago1h,
      dispatched: ago30m,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620016",
      customer: "杨女士",
      phone: "13900000016",
      district: "海淀区",
      service: "深度保洁",
      address: "上地 联想总部 园区 2号楼",
      start: in2h,
      duration: 180,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
    {
      order_no: "ORD20260620017",
      customer: "朱先生",
      phone: "13900000017",
      district: "丰台区",
      service: "日常保洁",
      address: "丽泽商务区 平安金融中心 1205",
      start: in5h,
      duration: 90,
      status: "pending_dispatch",
      worker: null,
      created: now,
      dispatched: null,
      accepted: null,
      started: null,
      ended: null,
      actual: null,
      completed: null,
    },
  ];

  ordersData.forEach((o) => {
    const id = uuidv4();
    const wid = o.worker ? workerIds[o.worker] : null;
    const cancelledAt = o.status === "cancelled" ? ago30m : null;
    orderStmt.run(
      id,
      o.order_no,
      o.customer,
      o.phone,
      districtIds[o.district],
      o.service,
      o.address,
      o.start,
      o.duration,
      o.status,
      wid,
      o.accepted,
      o.started,
      o.ended,
      o.actual,
      o.created,
      o.dispatched,
      o.completed,
      cancelledAt,
      o.status === "redispatched" ? 1 : 0,
    );
  });

  const orderNoToId = {};
  db.prepare("SELECT id, order_no FROM orders")
    .all()
    .forEach((r) => (orderNoToId[r.order_no] = r.id));

  const dispatchStmt = db.prepare(`
    INSERT OR IGNORE INTO dispatch_records (id, order_id, worker_id, dispatched_at, responded_at, response_status, is_timeout, is_cross_district, round_number, is_active, rejection_reason, is_success)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620001"],
    workerIds["张阿姨"],
    ago3h,
    ago3h,
    "accepted",
    0,
    0,
    1,
    1,
    null,
    1,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620002"],
    workerIds["王阿姨"],
    ago1h,
    ago1h,
    "accepted",
    0,
    0,
    1,
    1,
    null,
    1,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620003"],
    workerIds["赵阿姨"],
    ago30m,
    ago30m,
    "accepted",
    0,
    0,
    1,
    1,
    null,
    1,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620005"],
    workerIds["郑阿姨"],
    ago30m,
    null,
    null,
    0,
    0,
    1,
    1,
    null,
    0,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620007"],
    workerIds["褚阿姨"],
    ago1h,
    ago30m,
    "rejected",
    0,
    0,
    1,
    0,
    "worker_rejected",
    0,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620007"],
    workerIds["陈阿姨"],
    ago30m,
    null,
    null,
    0,
    0,
    2,
    1,
    null,
    0,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620011"],
    workerIds["卫阿姨"],
    ago30m,
    ago30m,
    "accepted",
    0,
    0,
    1,
    1,
    null,
    1,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620013"],
    workerIds["李阿姨"],
    ago1h30m,
    ago1h,
    "accepted",
    0,
    0,
    1,
    1,
    null,
    1,
  );
  dispatchStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620015"],
    workerIds["张阿姨"],
    ago30m,
    null,
    null,
    0,
    0,
    1,
    1,
    null,
    0,
  );

  const collisionStmt = db.prepare(`
    INSERT OR IGNORE INTO collision_records (id, order_id, worker_id, collision_reason, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  collisionStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620002"],
    workerIds["张阿姨"],
    "worker_has_overlapping_order",
    ago1h,
  );
  collisionStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620003"],
    workerIds["孙阿姨"],
    "worker_exceeded_max_concurrent",
    ago30m,
  );
  collisionStmt.run(
    uuidv4(),
    orderNoToId["ORD20260620015"],
    workerIds["李阿姨"],
    "worker_has_overlapping_order",
    ago30m,
  );

  console.log(
    "Orders and related records seeded (17 orders including cross-district scenarios).",
  );
  console.log("Database initialization complete.");
}

function main() {
  console.log("Initializing database...");
  createTables();
  addColumnsIfNotExist();
  seedData();
}

main();
