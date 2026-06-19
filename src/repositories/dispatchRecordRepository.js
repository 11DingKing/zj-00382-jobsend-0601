const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

const dispatchRecordRepository = {
  findByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT dr.*, w.name AS worker_name
      FROM dispatch_records dr
      LEFT JOIN workers w ON dr.worker_id = w.id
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
      SELECT dr.*, o.order_no, o.service_type, o.customer_name
      FROM dispatch_records dr
      LEFT JOIN orders o ON dr.order_id = o.id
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
        id, order_id, worker_id, dispatched_at, responded_at, response_status, is_timeout
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_id,
      data.worker_id,
      data.dispatched_at || now,
      data.responded_at || null,
      data.response_status || null,
      data.is_timeout || 0,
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
        responded_at = ?, response_status = ?, is_timeout = ?
      WHERE id = ?
    `,
    ).run(
      updated.responded_at,
      updated.response_status,
      updated.is_timeout,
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
};

module.exports = dispatchRecordRepository;
