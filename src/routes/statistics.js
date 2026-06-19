const express = require("express");
const statisticsService = require("../services/statisticsService");
const { success } = require("../utils/response");

const router = express.Router();

router.get("/overview", (req, res) => {
  const stats = statisticsService.getOverallStatistics();
  success(res, stats);
});

router.get("/districts", (req, res) => {
  const stats = statisticsService.getDistrictStatistics();
  success(res, { district_statistics: stats, total: stats.length });
});

router.get("/workers", (req, res) => {
  const stats = statisticsService.getWorkerStatistics();
  success(res, { worker_statistics: stats, total: stats.length });
});

module.exports = router;
