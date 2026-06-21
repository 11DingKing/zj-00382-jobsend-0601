const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

const orderRepository = {
  findAll(options = {}) {
    const { status, districtId, workerId, customerPhone } = options;
    const conditions = [];
    const params = [];
    if (status) {
      conditions.push("o.status = ?");
      params.push(status);
    }
    if (districtId) {
      conditions.push("o.district_id = ?");
      params.push(districtId);
    }
    if (workerId) {
      conditions.push("o.assigned_worker_id = ?");
      params.push(workerId);
    }
    if (customerPhone) {
      conditions.push("o.customer_phone = ?");
      params.push(customerPhone);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    return db
      .prepare(
        `
      SELECT o.*, d.name AS district_name, w.name AS worker_name
      FROM orders o
      LEFT JOIN districts d ON o.district_id = d.id
      LEFT JOIN workers w ON o.assigned_worker_id = w.id
      ${where}
      ORDER BY o.created_at DESC
    `,
      )
      .all(...params);
  },

  findById(id) {
    return db
      .prepare(
        `
      SELECT o.*, d.name AS district_name, w.name AS worker_name
      FROM orders o
      LEFT JOIN districts d ON o.district_id = d.id
      LEFT JOIN workers w ON o.assigned_worker_id = w.id
      WHERE o.id = ?
    `,
      )
      .get(id);
  },

  findByOrderNo(orderNo) {
    return db
      .prepare(
        `
      SELECT o.*, d.name AS district_name, w.name AS worker_name
      FROM orders o
      LEFT JOIN districts d ON o.district_id = d.id
      LEFT JOIN workers w ON o.assigned_worker_id = w.id
      WHERE o.order_no = ?
    `,
      )
      .get(orderNo);
  },

  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO orders (
        id, order_no, customer_name, customer_phone, district_id,
        service_type, address, expected_start_time, service_duration_minutes,
        status, assigned_worker_id, accepted_at, service_started_at, service_ended_at,
        actual_duration_minutes, created_at, dispatched_at, completed_at, cancelled_at,
        redispatched_count, has_manual_intervention, first_intervention_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_no,
      data.customer_name,
      data.customer_phone,
      data.district_id,
      data.service_type,
      data.address,
      data.expected_start_time,
      data.service_duration_minutes,
      data.status || "pending_dispatch",
      data.assigned_worker_id || null,
      data.accepted_at || null,
      data.service_started_at || null,
      data.service_ended_at || null,
      data.actual_duration_minutes || null,
      data.created_at || now,
      data.dispatched_at || null,
      data.completed_at || null,
      data.cancelled_at || null,
      data.redispatched_count || 0,
      data.has_manual_intervention || 0,
      data.first_intervention_at || null,
    );
    return this.findById(id);
  },

  update(id, data) {
    const existing = this.findById(id);
    if (!existing) return null;
    const updated = { ...existing, ...data };
    db.prepare(
      `
      UPDATE orders SET
        order_no = ?, customer_name = ?, customer_phone = ?, district_id = ?,
        service_type = ?, address = ?, expected_start_time = ?, service_duration_minutes = ?,
        status = ?, assigned_worker_id = ?, accepted_at = ?, service_started_at = ?,
        service_ended_at = ?, actual_duration_minutes = ?, created_at = ?,
        dispatched_at = ?, completed_at = ?, cancelled_at = ?, redispatched_count = ?,
        has_manual_intervention = ?, first_intervention_at = ?
      WHERE id = ?
    `,
    ).run(
      updated.order_no,
      updated.customer_name,
      updated.customer_phone,
      updated.district_id,
      updated.service_type,
      updated.address,
      updated.expected_start_time,
      updated.service_duration_minutes,
      updated.status,
      updated.assigned_worker_id,
      updated.accepted_at,
      updated.service_started_at,
      updated.service_ended_at,
      updated.actual_duration_minutes,
      updated.created_at,
      updated.dispatched_at,
      updated.completed_at,
      updated.cancelled_at,
      updated.redispatched_count,
      updated.has_manual_intervention || 0,
      updated.first_intervention_at || null,
      id,
    );
    return this.findById(id);
  },

  markManualIntervention(orderId) {
    const existing = this.findById(orderId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const firstAt = existing.first_intervention_at || now;
    db.prepare(
      `
      UPDATE orders SET
        has_manual_intervention = 1,
        first_intervention_at = ?
      WHERE id = ?
    `,
    ).run(firstAt, orderId);
    return this.findById(orderId);
  },

  findActiveOrdersByWorker(workerId) {
    return db
      .prepare(
        `
      SELECT * FROM orders
      WHERE assigned_worker_id = ?
        AND status IN ('dispatched', 'accepted', 'in_service')
      ORDER BY expected_start_time
    `,
      )
      .all(workerId);
  },

  findDispatchedOrdersBefore(isoTime) {
    return db
      .prepare(
        `
      SELECT * FROM orders
      WHERE status = 'dispatched'
        AND dispatched_at IS NOT NULL
        AND dispatched_at <= ?
    `,
      )
      .all(isoTime);
  },

  getDistrictOrderCounts() {
    return db
      .prepare(
        `
      SELECT d.id AS district_id, d.name AS district_name,
             COUNT(o.id) AS order_count,
             SUM(CASE WHEN o.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
      FROM districts d
      LEFT JOIN orders o ON d.id = o.district_id
      GROUP BY d.id, d.name
      ORDER BY order_count DESC
    `,
      )
      .all();
  },

  getAllDispatchedForAverageTime() {
    return db
      .prepare(
        `
      SELECT o.id, o.created_at, d.dispatched_at, d.accepted_at, d.response_status
      FROM orders o
      JOIN dispatch_records d ON d.order_id = o.id
      WHERE d.response_status IS NOT NULL
      ORDER BY d.dispatched_at
    `,
      )
      .all();
  },

  getTotalDispatchedAndAccepted() {
    const row = db
      .prepare(
        `
      SELECT
        COUNT(DISTINCT order_id) AS total_dispatched_orders,
        SUM(CASE WHEN response_status = 'accepted' THEN 1 ELSE 0 END) AS total_accepted_dispatches,
        COUNT(*) AS total_dispatch_attempts
      FROM dispatch_records
      WHERE response_status IS NOT NULL
    `,
      )
      .get();
    return row;
  },

  getCollisionCount() {
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM collision_records")
      .get();
    return row ? row.count : 0;
  },
};

module.exports = orderRepository;
