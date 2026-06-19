const express = require("express");
const dispatchService = require("../services/dispatchService");
const orderService = require("../services/orderService");
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");
const { success, fail } = require("../utils/response");

const router = express.Router();

router.get("/orders/:orderId/candidates", (req, res) => {
  const result = dispatchService.getDispatchCandidates(req.params.orderId);
  if (!result.success) return fail(res, result.error, "", 404);
  success(res, {
    order: result.order,
    candidates: result.candidates,
    total: result.candidates.length,
  });
});

router.post("/orders/:orderId/dispatch", (req, res) => {
  const { worker_id } = req.body || {};
  let result;
  if (worker_id) {
    result = dispatchService.dispatchToSpecificWorker(
      req.params.orderId,
      worker_id,
    );
  } else {
    result = dispatchService.dispatchToNext(req.params.orderId);
  }
  if (!result.success) {
    return fail(
      res,
      result.error,
      result.collision_reasons ? result.collision_reasons.join(",") : "",
      400,
    );
  }
  success(res, result, "dispatched");
});

router.post("/orders/:orderId/respond", (req, res) => {
  const { worker_id, action } = req.body || {};
  if (!worker_id || !action) {
    return fail(res, "WORKER_ID_AND_ACTION_REQUIRED");
  }
  if (!["accept", "reject"].includes(action)) {
    return fail(res, "INVALID_ACTION");
  }
  const result = dispatchService.workerRespond(
    req.params.orderId,
    worker_id,
    action,
  );
  if (!result.success) return fail(res, result.error, "", 400);
  success(res, result, `worker_${action}ed`);
});

router.post("/orders/:orderId/redispatch", (req, res) => {
  const reason = (req.body && req.body.reason) || "manual";
  const result = dispatchService.redispatch(req.params.orderId, reason);
  if (!result.success) return fail(res, result.error, "", 400);
  success(res, result, "redispatched");
});

router.post("/process-timeouts", (req, res) => {
  const timeoutMinutes = (req.body && req.body.timeout_minutes) || 10;
  const result = dispatchService.processTimeoutDispatches(timeoutMinutes);
  success(res, result);
});

router.get("/records", (req, res) => {
  const { order_id, worker_id } = req.query;
  let records = [];
  if (order_id) {
    records = dispatchRecordRepository.findByOrderId(order_id);
  } else if (worker_id) {
    records = dispatchRecordRepository.findByWorkerId(worker_id);
  } else {
    return fail(res, "ORDER_ID_OR_WORKER_ID_REQUIRED");
  }
  success(res, { records, total: records.length });
});

router.get("/collisions", (req, res) => {
  const { order_id, worker_id } = req.query;
  const records = collisionRecordRepository.findAll({
    orderId: order_id,
    workerId: worker_id,
  });
  const grouped = collisionRecordRepository.groupByReason();
  success(res, {
    records,
    total: records.length,
    by_reason: grouped,
  });
});

router.get("/workers/:workerId/active-orders", (req, res) => {
  const result = orderService.getWorkerActiveOrders(req.params.workerId);
  if (!result.success) return fail(res, result.error, "", 404);
  success(res, result);
});

module.exports = router;
