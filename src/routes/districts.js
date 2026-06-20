const express = require("express");
const { v4: uuidv4 } = require("uuid");
const { districtRepository } = require("../repositories/districtRepository");
const { success, fail } = require("../utils/response");

const router = express.Router();

router.get("/", (req, res) => {
  const list = districtRepository.findAll();
  success(res, { districts: list, total: list.length });
});

router.get("/:id", (req, res) => {
  const district = districtRepository.findById(req.params.id);
  if (!district) return fail(res, "DISTRICT_NOT_FOUND", "", 404);
  success(res, { district });
});

router.post("/", (req, res) => {
  const { name, latitude, longitude } = req.body || {};
  if (!name) return fail(res, "NAME_REQUIRED");
  const existing = districtRepository.findByName(name);
  if (existing) return fail(res, "DISTRICT_ALREADY_EXISTS");
  const district = districtRepository.create(
    uuidv4(),
    name,
    latitude || 0,
    longitude || 0,
  );
  success(res, { district }, "created");
});

module.exports = router;
