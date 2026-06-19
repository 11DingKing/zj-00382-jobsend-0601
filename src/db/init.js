const db = require('./connection');
const { v4: uuidv4 } = require('uuid');

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS districts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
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

    CREATE INDEX IF NOT EXISTS idx_orders_district ON orders(district_id);
    CREATE INDEX IF NOT EXISTS idx_orders_worker ON orders(assigned_worker_id);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_dispatch_order ON dispatch_records(order_id);
    CREATE INDEX IF NOT EXISTS idx_workers_district ON workers(district_id);
  `);
  console.log('Tables created successfully.');
}

function seedData() {
  const now = new Date().toISOString();
  const in1h = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const in2h = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const in3h = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
  const in4h = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  const ago30m = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const ago1h = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const ago2h = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  const districtIds = {};
  const districtNames = ['朝阳区', '海淀区', '西城区', '东城区', '丰台区'];
  const districtStmt = db.prepare('INSERT OR IGNORE INTO districts (id, name) VALUES (?, ?)');
  districtNames.forEach(name => {
    const id = uuidv4();
    districtStmt.run(id, name);
    const saved = db.prepare('SELECT id FROM districts WHERE name = ?').get(name);
    districtIds[name] = saved.id;
  });
  console.log('Districts seeded.');

  const workersData = [
    { name: '张阿姨', phone: '13800000001', district: '朝阳区', skills: ['日常保洁', '深度保洁'], max: 3 },
    { name: '李阿姨', phone: '13800000002', district: '朝阳区', skills: ['日常保洁', '做饭'], max: 2 },
    { name: '王阿姨', phone: '13800000003', district: '朝阳区', skills: ['深度保洁', '家电清洗'], max: 3 },
    { name: '赵阿姨', phone: '13800000004', district: '海淀区', skills: ['日常保洁', '深度保洁', '做饭'], max: 3 },
    { name: '孙阿姨', phone: '13800000005', district: '海淀区', skills: ['老人陪护', '做饭'], max: 2 },
    { name: '周阿姨', phone: '13800000006', district: '海淀区', skills: ['家电清洗', '深度保洁'], max: 3 },
    { name: '吴阿姨', phone: '13800000007', district: '西城区', skills: ['日常保洁', '做饭'], max: 2 },
    { name: '郑阿姨', phone: '13800000008', district: '西城区', skills: ['日常保洁', '深度保洁'], max: 3 },
    { name: '冯阿姨', phone: '13800000009', district: '东城区', skills: ['日常保洁', '老人陪护'], max: 3 },
    { name: '陈阿姨', phone: '13800000010', district: '丰台区', skills: ['日常保洁', '家电清洗', '做饭'], max: 3 },
    { name: '褚阿姨', phone: '13800000011', district: '丰台区', skills: ['深度保洁', '日常保洁'], max: 2 },
  ];

  const workerIds = {};
  const workerStmt = db.prepare(`
    INSERT OR IGNORE INTO workers (id, name, phone, district_id, skills, max_concurrent, status)
    VALUES (?, ?, ?, ?, ?, ?, 'on_duty')
  `);
  workersData.forEach(w => {
    const id = uuidv4();
    workerStmt.run(id, w.name, w.phone, districtIds[w.district], JSON.stringify(w.skills), w.max);
    const saved = db.prepare('SELECT id FROM workers WHERE phone = ?').get(w.phone);
    workerIds[w.name] = saved.id;
  });
  console.log('Workers seeded.');

  const orderStmt = db.prepare(`
    INSERT OR IGNORE INTO orders (id, order_no, customer_name, customer_phone, district_id,
      service_type, address, expected_start_time, service_duration_minutes, status,
      assigned_worker_id, accepted_at, service_started_at, service_ended_at,
      actual_duration_minutes, created_at, dispatched_at, completed_at, cancelled_at, redispatched_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const ordersData = [
    {
      order_no: 'ORD20260620001', customer: '刘先生', phone: '13900000001', district: '朝阳区',
      service: '日常保洁', address: '望京SOHO T1 1201', start: in1h, duration: 120,
      status: 'completed', worker: '张阿姨', created: ago2h, dispatched: ago2h,
      accepted: ago2h, started: ago1h, ended: ago30m, actual: 90, completed: ago30m
    },
    {
      order_no: 'ORD20260620002', customer: '陈女士', phone: '13900000002', district: '朝阳区',
      service: '深度保洁', address: '国贸大厦 A座 2508', start: in2h, duration: 240,
      status: 'in_service', worker: '王阿姨', created: ago1h, dispatched: ago1h,
      accepted: ago1h, started: ago30m, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620003', customer: '王先生', phone: '13900000003', district: '海淀区',
      service: '做饭', address: '中关村软件园 8号楼', start: in3h, duration: 90,
      status: 'accepted', worker: '赵阿姨', created: ago30m, dispatched: ago30m,
      accepted: ago30m, started: null, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620004', customer: '赵女士', phone: '13900000004', district: '海淀区',
      service: '日常保洁', address: '五道口华清嘉园 3-2-501', start: in4h, duration: 120,
      status: 'pending_dispatch', worker: null, created: now, dispatched: null,
      accepted: null, started: null, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620005', customer: '孙先生', phone: '13900000005', district: '西城区',
      service: '深度保洁', address: '金融街 金融中心 B座 1802', start: in2h, duration: 180,
      status: 'dispatched', worker: '郑阿姨', created: ago30m, dispatched: ago30m,
      accepted: null, started: null, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620006', customer: '周女士', phone: '13900000006', district: '东城区',
      service: '老人陪护', address: '东直门南大街 1号 3-1-101', start: in3h, duration: 240,
      status: 'pending_dispatch', worker: null, created: now, dispatched: null,
      accepted: null, started: null, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620007', customer: '吴先生', phone: '13900000007', district: '丰台区',
      service: '家电清洗', address: '方庄芳古园 1区 5号楼', start: in1h, duration: 120,
      status: 'redispatched', worker: '陈阿姨', created: ago1h, dispatched: ago30m,
      accepted: null, started: null, ended: null, actual: null, completed: null
    },
    {
      order_no: 'ORD20260620008', customer: '郑女士', phone: '13900000008', district: '西城区',
      service: '日常保洁', address: '西单大悦城 写字楼 905', start: in4h, duration: 90,
      status: 'cancelled', worker: null, created: ago2h, dispatched: null,
      accepted: null, started: null, ended: null, actual: null, completed: null
    },
  ];

  ordersData.forEach(o => {
    const id = uuidv4();
    const wid = o.worker ? workerIds[o.worker] : null;
    const cancelledAt = o.status === 'cancelled' ? ago30m : null;
    orderStmt.run(id, o.order_no, o.customer, o.phone, districtIds[o.district],
      o.service, o.address, o.start, o.duration, o.status, wid,
      o.accepted, o.started, o.ended, o.actual, o.created, o.dispatched,
      o.completed, cancelledAt, o.status === 'redispatched' ? 1 : 0);
  });

  const orderNoToId = {};
  db.prepare('SELECT id, order_no FROM orders').all().forEach(r => orderNoToId[r.order_no] = r.id);

  const dispatchStmt = db.prepare(`
    INSERT OR IGNORE INTO dispatch_records (id, order_id, worker_id, dispatched_at, responded_at, response_status, is_timeout)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620001'], workerIds['张阿姨'], ago2h, ago2h, 'accepted', 0);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620002'], workerIds['王阿姨'], ago1h, ago1h, 'accepted', 0);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620003'], workerIds['赵阿姨'], ago30m, ago30m, 'accepted', 0);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620005'], workerIds['郑阿姨'], ago30m, null, null, 0);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620007'], workerIds['褚阿姨'], ago1h, ago30m, 'rejected', 0);
  dispatchStmt.run(uuidv4(), orderNoToId['ORD20260620007'], workerIds['陈阿姨'], ago30m, null, null, 0);

  const collisionStmt = db.prepare(`
    INSERT OR IGNORE INTO collision_records (id, order_id, worker_id, collision_reason, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  collisionStmt.run(uuidv4(), orderNoToId['ORD20260620002'], workerIds['张阿姨'], 'worker_has_overlapping_order', ago1h);
  collisionStmt.run(uuidv4(), orderNoToId['ORD20260620003'], workerIds['孙阿姨'], 'worker_exceeded_max_concurrent', ago30m);

  console.log('Orders and related records seeded.');
  console.log('Database initialization complete.');
}

function main() {
  console.log('Initializing database...');
  createTables();
  seedData();
}

main();
