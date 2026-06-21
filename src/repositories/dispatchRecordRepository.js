const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

const dispatchRecordRepository = {
  findByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT dr.*, w.name AS worker_name, d.name AS worker_district_name
      FROM dispatch_records dr
      LEFT JOIN workers w ON dr.worker_id = w.id
      LEFT JOIN districts d ON w.district_id = d.id
      WHERE dr.order_id = ?
      ORDER BY dr.dispatched_at DESC
    `,
      )
      .all(orderId);
  },

  findByWorkerId(workerId) {
    return db
      .prepare(
        `
      SELECT dr.*, o.order_no, o.service_type, o.customer_name,
             o.expected_start_time, o.service_duration_minutes,
             od.name AS order_district_name
      FROM dispatch_records dr
      LEFT JOIN orders o ON dr.order_id = o.id
      LEFT JOIN districts od ON o.district_id = od.id
      WHERE dr.worker_id = ?
      ORDER BY dr.dispatched_at DESC
    `,
      )
      .all(workerId);
  },

  findById(id) {
    return db.prepare("SELECT * FROM dispatch_records WHERE id = ?").get(id);
  },

  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO dispatch_records (
        id, order_id, worker_id, dispatched_at, responded_at, response_status,
        is_timeout, is_cross_district, is_manual_dispatch, intervention_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_id,
      data.worker_id,
      data.dispatched_at || now,
      data.responded_at || null,
      data.response_status || null,
      data.is_timeout || 0,
      data.is_cross_district || 0,
      data.is_manual_dispatch || 0,
      data.intervention_id || null,
    );
    return this.findById(id);
  },

  update(id, data) {
    const existing = this.findById(id);
    if (!existing) return null;
    const updated = { ...existing, ...data };
    db.prepare(
      `
      UPDATE dispatch_records SET
        responded_at = ?, response_status = ?, is_timeout = ?, is_cross_district = ?,
        is_manual_dispatch = ?, intervention_id = ?
      WHERE id = ?
    `,
    ).run(
      updated.responded_at,
      updated.response_status,
      updated.is_timeout,
      updated.is_cross_district || existing.is_cross_district || 0,
      updated.is_manual_dispatch || existing.is_manual_dispatch || 0,
      updated.intervention_id || existing.intervention_id || null,
      id,
    );
    return this.findById(id);
  },

  findLatestForOrderAndWorker(orderId, workerId) {
    return db
      .prepare(
        `
      SELECT * FROM dispatch_records
      WHERE order_id = ? AND worker_id = ?
      ORDER BY dispatched_at DESC
      LIMIT 1
    `,
      )
      .get(orderId, workerId);
  },

  getCrossDistrictStats() {
    return db
      .prepare(
        `
      SELECT
        COUNT(*) AS total_dispatches,
        SUM(is_cross_district) AS cross_district_count,
        SUM(CASE WHEN response_status = 'accepted' THEN 1 ELSE 0 END) AS accepted_count,
        SUM(CASE WHEN response_status = 'accepted' AND is_cross_district = 1 THEN 1 ELSE 0 END) AS cross_district_accepted
      FROM dispatch_records
      WHERE response_status IS NOT NULL
    `,
      )
      .get();
  },
};

module.exports = dispatchRecordRepository;
