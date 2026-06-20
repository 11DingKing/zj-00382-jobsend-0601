const express = require("express");
const workerRepository = require("../repositories/workerRepository");
const { districtRepository } = require("../repositories/districtRepository");
const { success, fail } = require("../utils/response");

const router = express.Router();

router.get("/", (req, res) => {
  const { district_id, status } = req.query;
  const list = workerRepository.findAll({
    districtId: district_id,
    status,
  });
  const enriched = list.map((w) => {
    const d = districtRepository.findById(w.district_id);
    return { ...w, district_name: d ? d.name : null };
  });
  success(res, { workers: enriched, total: enriched.length });
});

router.get("/:id", (req, res) => {
  const worker = workerRepository.findById(req.params.id);
  if (!worker) return fail(res, "WORKER_NOT_FOUND", "", 404);
  const district = districtRepository.findById(worker.district_id);
  success(res, {
    worker: { ...worker, district_name: district ? district.name : null },
  });
});

router.post("/", (req, res) => {
  const data = req.body || {};
  if (!data.name || !data.phone || !data.district_id) {
    return fail(res, "MISSING_FIELDS");
  }
  const district = districtRepository.findById(data.district_id);
  if (!district) return fail(res, "DISTRICT_NOT_FOUND");
  if (workerRepository.findByPhone(data.phone)) {
    return fail(res, "PHONE_ALREADY_EXISTS");
  }
  const worker = workerRepository.create(data);
  success(res, { worker }, "created");
});

router.put("/:id", (req, res) => {
  const worker = workerRepository.findById(req.params.id);
  if (!worker) return fail(res, "WORKER_NOT_FOUND", "", 404);
  const data = req.body || {};
  if (data.district_id) {
    const d = districtRepository.findById(data.district_id);
    if (!d) return fail(res, "DISTRICT_NOT_FOUND");
  }
  const updated = workerRepository.update(req.params.id, data);
  success(res, { worker: updated });
});

module.exports = router;
