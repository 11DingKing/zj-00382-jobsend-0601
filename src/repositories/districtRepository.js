const db = require("../db/connection");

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

  create(id, name) {
    db.prepare("INSERT INTO districts (id, name) VALUES (?, ?)").run(id, name);
    return this.findById(id);
  },
};

module.exports = districtRepository;
