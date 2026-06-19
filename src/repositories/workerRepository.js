const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");

function parseSkills(row) {
  if (row && row.skills) {
    try {
      row.skills = JSON.parse(row.skills);
    } catch (e) {
      row.skills = [];
    }
  }
  return row;
}

const workerRepository = {
  findAll(options = {}) {
    const { districtId, status } = options;
    const conditions = [];
    const params = [];
    if (districtId) {
      conditions.push("district_id = ?");
      params.push(districtId);
    }
    if (status) {
      conditions.push("status = ?");
      params.push(status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db
      .prepare(`SELECT * FROM workers ${where} ORDER BY name`)
      .all(...params);
    return rows.map(parseSkills);
  },

  findById(id) {
    const row = db.prepare("SELECT * FROM workers WHERE id = ?").get(id);
    return parseSkills(row);
  },

  findByPhone(phone) {
    const row = db.prepare("SELECT * FROM workers WHERE phone = ?").get(phone);
    return parseSkills(row);
  },

  create(data) {
    const id = data.id || uuidv4();
    db.prepare(
      `
      INSERT INTO workers (id, name, phone, district_id, skills, max_concurrent, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      data.name,
      data.phone,
      data.district_id,
      JSON.stringify(data.skills || []),
      data.max_concurrent || 3,
      data.status || "on_duty",
    );
    return this.findById(id);
  },

  update(id, data) {
    const existing = this.findById(id);
    if (!existing) return null;
    const updated = { ...existing, ...data };
    db.prepare(
      `
      UPDATE workers SET name = ?, phone = ?, district_id = ?, skills = ?, max_concurrent = ?, status = ?
      WHERE id = ?
    `,
    ).run(
      updated.name,
      updated.phone,
      updated.district_id,
      JSON.stringify(updated.skills || []),
      updated.max_concurrent,
      updated.status,
      id,
    );
    return this.findById(id);
  },

  findEligibleForDispatch(districtId, serviceType) {
    const rows = db
      .prepare(
        `
      SELECT * FROM workers
      WHERE district_id = ?
        AND status = 'on_duty'
      ORDER BY name
    `,
      )
      .all(districtId);
    return rows
      .map(parseSkills)
      .filter((w) => (w.skills || []).includes(serviceType));
  },
};

module.exports = workerRepository;
