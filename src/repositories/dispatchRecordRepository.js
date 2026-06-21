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

  getNextRoundNumber(orderId) {
    const row = db
      .prepare(
        `
      SELECT COALESCE(MAX(round_number), 0) + 1 AS next_round
      FROM dispatch_records
      WHERE order_id = ?
    `,
      )
      .get(orderId);
    return row ? row.next_round : 1;
  },

  markAllInactiveForOrder(orderId) {
    db.prepare(
      `
      UPDATE dispatch_records
      SET is_active = 0
      WHERE order_id = ?
    `,
    ).run(orderId);
  },

  markSuccess(recordId) {
    db.prepare(
      `
      UPDATE dispatch_records
      SET is_success = 1
      WHERE id = ?
    `,
    ).run(recordId);
  },

  findActiveByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT dr.*, w.name AS worker_name, d.name AS worker_district_name
      FROM dispatch_records dr
      LEFT JOIN workers w ON dr.worker_id = w.id
      LEFT JOIN districts d ON w.district_id = d.id
      WHERE dr.order_id = ? AND dr.is_active = 1
      ORDER BY dr.dispatched_at DESC
      LIMIT 1
    `,
      )
      .get(orderId);
  },

  findHistoryByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT dr.*, w.name AS worker_name, d.name AS worker_district_name
      FROM dispatch_records dr
      LEFT JOIN workers w ON dr.worker_id = w.id
      LEFT JOIN districts d ON w.district_id = d.id
      WHERE dr.order_id = ?
      ORDER BY dr.round_number ASC
    `,
      )
      .all(orderId);
  },

  findSuccessfulByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT dr.*, w.name AS worker_name, d.name AS worker_district_name
      FROM dispatch_records dr
      LEFT JOIN workers w ON dr.worker_id = w.id
      LEFT JOIN districts d ON w.district_id = d.id
      WHERE dr.order_id = ? AND dr.is_success = 1
      ORDER BY dr.dispatched_at DESC
      LIMIT 1
    `,
      )
      .get(orderId);
  },

  findRejectedWorkerIdsByOrderId(orderId) {
    const rows = db
      .prepare(
        `
      SELECT DISTINCT worker_id
      FROM dispatch_records
      WHERE order_id = ? AND response_status IN ('rejected', 'timeout')
    `,
      )
      .all(orderId);
    return rows.map((r) => r.worker_id);
  },

  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    const roundNumber =
      data.round_number || this.getNextRoundNumber(data.order_id);
    db.prepare(
      `
      INSERT INTO dispatch_records (
        id, order_id, worker_id, dispatched_at, responded_at, response_status,
        is_timeout, is_cross_district, is_manual_dispatch, intervention_id,
        round_number, is_active, rejection_reason, is_success
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      roundNumber,
      data.is_active !== undefined ? data.is_active : 1,
      data.rejection_reason || null,
      data.is_success || 0,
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
        is_manual_dispatch = ?, intervention_id = ?, round_number = ?, is_active = ?,
        rejection_reason = ?, is_success = ?
      WHERE id = ?
    `,
    ).run(
      updated.responded_at,
      updated.response_status,
      updated.is_timeout,
      updated.is_cross_district !== undefined
        ? updated.is_cross_district
        : existing.is_cross_district || 0,
      updated.is_manual_dispatch !== undefined
        ? updated.is_manual_dispatch
        : existing.is_manual_dispatch || 0,
      updated.intervention_id !== undefined
        ? updated.intervention_id
        : existing.intervention_id || null,
      updated.round_number !== undefined
        ? updated.round_number
        : existing.round_number || 1,
      updated.is_active !== undefined
        ? updated.is_active
        : existing.is_active || 1,
      updated.rejection_reason !== undefined
        ? updated.rejection_reason
        : existing.rejection_reason || null,
      updated.is_success !== undefined
        ? updated.is_success
        : existing.is_success || 0,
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
