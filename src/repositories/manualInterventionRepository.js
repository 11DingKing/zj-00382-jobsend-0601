const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

const manualInterventionRepository = {
  findById(id) {
    return db
      .prepare(
        `
      SELECT mi.*,
             o.order_no, o.service_type, o.district_id,
             od.name AS district_name,
             bw.name AS before_worker_name,
             aw.name AS after_worker_name
      FROM manual_interventions mi
      LEFT JOIN orders o ON mi.order_id = o.id
      LEFT JOIN districts od ON o.district_id = od.id
      LEFT JOIN workers bw ON mi.before_worker_id = bw.id
      LEFT JOIN workers aw ON mi.after_worker_id = aw.id
      WHERE mi.id = ?
    `,
      )
      .get(id);
  },

  findByOrderId(orderId) {
    return db
      .prepare(
        `
      SELECT mi.*,
             bw.name AS before_worker_name,
             aw.name AS after_worker_name
      FROM manual_interventions mi
      LEFT JOIN workers bw ON mi.before_worker_id = bw.id
      LEFT JOIN workers aw ON mi.after_worker_id = aw.id
      WHERE mi.order_id = ?
      ORDER BY mi.created_at DESC
    `,
      )
      .all(orderId);
  },

  findAll(options = {}) {
    const { orderId, workerId, interventionType, districtId } = options;
    const conditions = [];
    const params = [];

    if (orderId) {
      conditions.push("mi.order_id = ?");
      params.push(orderId);
    }
    if (workerId) {
      conditions.push("(mi.before_worker_id = ? OR mi.after_worker_id = ?)");
      params.push(workerId, workerId);
    }
    if (interventionType) {
      conditions.push("mi.intervention_type = ?");
      params.push(interventionType);
    }
    if (districtId) {
      conditions.push("o.district_id = ?");
      params.push(districtId);
    }

    const where = conditions.length
      ? `WHERE ${conditions.join(" AND ")}`
      : "";

    return db
      .prepare(
        `
      SELECT mi.*,
             o.order_no, o.service_type, o.district_id,
             od.name AS district_name,
             bw.name AS before_worker_name,
             aw.name AS after_worker_name
      FROM manual_interventions mi
      LEFT JOIN orders o ON mi.order_id = o.id
      LEFT JOIN districts od ON o.district_id = od.id
      LEFT JOIN workers bw ON mi.before_worker_id = bw.id
      LEFT JOIN workers aw ON mi.after_worker_id = aw.id
      ${where}
      ORDER BY mi.created_at DESC
    `,
      )
      .all(...params);
  },

  create(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO manual_interventions (
        id, order_id, intervention_type, dispatcher_name, reason,
        before_worker_id, after_worker_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_id,
      data.intervention_type,
      data.dispatcher_name || null,
      data.reason,
      data.before_worker_id || null,
      data.after_worker_id || null,
      data.created_at || now,
    );
    return this.findById(id);
  },

  getSkippedWorkersByIntervention(interventionId) {
    return db
      .prepare(
        `
      SELECT sw.*, w.name AS worker_name
      FROM skipped_workers sw
      LEFT JOIN workers w ON sw.worker_id = w.id
      WHERE sw.intervention_id = ?
      ORDER BY sw.created_at
    `,
      )
      .all(interventionId);
  },

  getSkippedWorkersByOrder(orderId) {
    return db
      .prepare(
        `
      SELECT sw.*, w.name AS worker_name, mi.reason AS intervention_reason
      FROM skipped_workers sw
      LEFT JOIN workers w ON sw.worker_id = w.id
      LEFT JOIN manual_interventions mi ON sw.intervention_id = mi.id
      WHERE sw.order_id = ?
      ORDER BY sw.created_at DESC
    `,
      )
      .all(orderId);
  },

  createSkippedWorker(data) {
    const id = data.id || uuidv4();
    const now = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO skipped_workers (
        id, order_id, worker_id, intervention_id, skip_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.order_id,
      data.worker_id,
      data.intervention_id,
      data.skip_reason,
      data.created_at || now,
    );
    return id;
  },

  getDistrictInterventionStats() {
    return db
      .prepare(
        `
      SELECT
        d.id AS district_id,
        d.name AS district_name,
        COUNT(DISTINCT mi.id) AS intervention_count,
        COUNT(DISTINCT mi.order_id) AS intervened_orders,
        SUM(CASE WHEN mi.intervention_type = 'manual_assign' THEN 1 ELSE 0 END) AS manual_assign_count,
        SUM(CASE WHEN mi.intervention_type = 'skip_worker' THEN 1 ELSE 0 END) AS skip_count,
        SUM(CASE WHEN mi.intervention_type = 'manual_redispatch' THEN 1 ELSE 0 END) AS manual_redispatch_count
      FROM districts d
      LEFT JOIN orders o ON d.id = o.district_id
      LEFT JOIN manual_interventions mi ON o.id = mi.order_id
      GROUP BY d.id, d.name
      ORDER BY intervention_count DESC
    `,
      )
      .all();
  },

  getInterventionTypeBreakdown() {
    return db
      .prepare(
        `
      SELECT
        intervention_type,
        COUNT(*) AS count,
        COUNT(DISTINCT order_id) AS order_count
      FROM manual_interventions
      GROUP BY intervention_type
      ORDER BY count DESC
    `,
      )
      .all();
  },
};

module.exports = manualInterventionRepository;
