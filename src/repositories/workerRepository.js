const db = require("../db/connection");
const { v4: uuidv4 } = require("uuid");
const {
  districtRepository,
  haversineDistanceKm,
} = require("./districtRepository");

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

function attachWorkerDistrictInfo(worker, orderDistrictId) {
  if (!worker) return worker;
  worker.district = districtRepository.findById(worker.district_id);
  if (orderDistrictId) {
    worker.distance_km = districtRepository.getDistanceKm(
      orderDistrictId,
      worker.district_id,
    );
    worker.is_same_district = worker.district_id === orderDistrictId;
  }
  return worker;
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

  findByIdWithDistrict(id, orderDistrictId = null) {
    const worker = this.findById(id);
    if (!worker) return null;
    return attachWorkerDistrictInfo(worker, orderDistrictId);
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

  findEligibleForDispatch(districtId, serviceType, maxDistanceKm = 15) {
    const orderDistrict = districtRepository.findById(districtId);
    if (!orderDistrict) return [];

    const rows = db
      .prepare(
        `
      SELECT * FROM workers
      WHERE status = 'on_duty'
      ORDER BY name
    `,
      )
      .all();

    const withSkills = rows
      .map(parseSkills)
      .filter((w) => (w.skills || []).includes(serviceType));

    const withDistance = withSkills.map((w) => {
      const workerDistrict = districtRepository.findById(w.district_id);
      let distanceKm = Infinity;
      if (workerDistrict) {
        distanceKm = haversineDistanceKm(
          orderDistrict.latitude,
          orderDistrict.longitude,
          workerDistrict.latitude,
          workerDistrict.longitude,
        );
      }
      return {
        ...w,
        district_name: workerDistrict ? workerDistrict.name : null,
        distance_km: distanceKm,
        is_same_district: w.district_id === districtId,
      };
    });

    return withDistance
      .filter((w) => w.distance_km <= maxDistanceKm)
      .sort((a, b) => {
        if (a.is_same_district !== b.is_same_district) {
          return a.is_same_district ? -1 : 1;
        }
        return a.distance_km - b.distance_km;
      });
  },
};

module.exports = workerRepository;
