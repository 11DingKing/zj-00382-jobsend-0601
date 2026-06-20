const db = require("../db/connection");

function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

const districtRepository = {
  findAll() {
    return db.prepare("SELECT * FROM districts ORDER BY name").all();
  },

  findById(id) {
    return db.prepare("SELECT * FROM districts WHERE id = ?").get(id);
  },

  findByName(name) {
    return db.prepare("SELECT * FROM districts WHERE name = ?").get(name);
  },

  create(id, name, latitude = 0, longitude = 0) {
    db.prepare(
      "INSERT INTO districts (id, name, latitude, longitude) VALUES (?, ?, ?, ?)",
    ).run(id, name, latitude, longitude);
    return this.findById(id);
  },

  getDistanceKm(districtIdA, districtIdB) {
    const a = this.findById(districtIdA);
    const b = this.findById(districtIdB);
    if (!a || !b) return Infinity;
    return haversineDistanceKm(
      a.latitude,
      a.longitude,
      b.latitude,
      b.longitude,
    );
  },

  findAllSortedByDistance(fromDistrictId) {
    const from = this.findById(fromDistrictId);
    if (!from) return [];
    const all = this.findAll();
    return all
      .map((d) => ({
        ...d,
        distance_km: haversineDistanceKm(
          from.latitude,
          from.longitude,
          d.latitude,
          d.longitude,
        ),
      }))
      .sort((a, b) => a.distance_km - b.distance_km);
  },
};

module.exports = { districtRepository, haversineDistanceKm };
