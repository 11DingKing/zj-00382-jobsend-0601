const dispatchDomain = require("../dispatch");
const metricsAggregator = dispatchDomain.statistics;

const statisticsService = {
  getOverallStatistics() {
    return metricsAggregator.getOverallStatistics();
  },

  getDistrictStatistics() {
    return metricsAggregator.getDistrictStatistics();
  },

  getWorkerStatistics() {
    return metricsAggregator.getWorkerStatistics();
  },
};

module.exports = statisticsService;
