const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

const collisionRecordRepository = {
  findAll(options = {}) {
    const { orderId, workerId } = options;
    const conditions = [];
    const params = [];
    if (orderId) {
      conditions.push("cr.order_id = ?");
      params.push(orderId);
    }
    if (workerId) {
      conditions.push("cr.worker_id = ?");
      params.push(workerId);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return db
      .prepare(
        `
      SELECT cr.*, o.order_no, w.name AS worker_name
      FROM collision_records cr
      LEFT JOIN orders o ON cr.order_id = o.id
      LEFT JOIN workers w ON cr.worker_id = w.id
      ${where}
      ORDER BY cr.created_at DESC
    `,
      )
      .all(...params);
  },

  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO collision_records (id, order_id, worker_id, collision_reason, created_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_id,
      data.worker_id,
      data.collision_reason,
      data.created_at || now,
    );
    return id;
  },

  count() {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM collision_records")
      .get();
    return row ? row.count : 0;
  },

  groupByReason() {
    return db
      .prepare(
        `
      SELECT collision_reason, COUNT(*) AS count
      FROM collision_records
      GROUP BY collision_reason
      ORDER BY count DESC
    `,
      )
      .all();
  },
};

module.exports = collisionRecordRepository;
