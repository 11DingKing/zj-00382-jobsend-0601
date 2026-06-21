const dispatchDomain = require("../dispatch");
const dispatchHistory = dispatchDomain.history;
const dispatchEngine = dispatchDomain.engine;

const dispatchService = {
  getDispatchCandidates(orderId) {
    return dispatchEngine.getDispatchCandidates(orderId);
  },

  dispatchToNext(orderId) {
    return dispatchEngine.dispatchToNext(orderId);
  },

  dispatchToSpecificWorker(orderId, workerId) {
    return dispatchEngine.dispatchToSpecificWorker(orderId, workerId);
  },

  workerRespond(orderId, workerId, action, options = {}) {
    return dispatchEngine.workerRespond(orderId, workerId, action, options);
  },

  redispatch(orderId, reason = "timeout") {
    return dispatchEngine.redispatch(orderId, reason);
  },

  processTimeoutDispatches(timeoutMinutes = 10) {
    return dispatchEngine.processTimeoutDispatches(timeoutMinutes);
  },

  manualAssignWorker(orderId, workerId, options = {}) {
    return dispatchEngine.manualAssignWorker(orderId, workerId, options);
  },

  skipWorker(orderId, workerId, options = {}) {
    return dispatchEngine.skipWorker(orderId, workerId, options);
  },

  manualRedispatch(orderId, options = {}) {
    return dispatchEngine.manualRedispatch(orderId, options);
  },

  getInterventionHistory(orderId) {
    return dispatchHistory.getInterventionHistory(orderId);
  },

  listInterventions(options = {}) {
    return dispatchHistory.listInterventions(options);
  },

  getOrderDispatchDetail(orderId) {
    return dispatchHistory.getOrderDispatchDetail(orderId);
  },
};

module.exports = dispatchService;
