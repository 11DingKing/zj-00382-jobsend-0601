const express = require("express");
const orderService = require("../services/orderService");
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");
const { success, fail } = require("../utils/response");

const router = express.Router();

router.post("/", async (req, res) => {
  const result = await orderService.createOrder(req.body || {});
  if (!result.success) {
    return fail(
      res,
      "INVALID_DATA",
      result.errors ? result.errors.join(", ") : "",
      400,
    );
  }
  success(res, { order: result.order }, "order_created");
});

router.get("/", (req, res) => {
  const { status, district_id, worker_id, customer_phone } = req.query;
  const result = orderService.listOrders({
    status,
    districtId: district_id,
    workerId: worker_id,
    customerPhone: customer_phone,
  });
  success(res, result);
});

router.get("/:id", (req, res) => {
  const result = orderService.getOrderDetail(req.params.id);
  if (!result.success) return fail(res, result.error, "", 404);
  const dispatchRecords = dispatchRecordRepository.findByOrderId(req.params.id);
  const collisionRecords = collisionRecordRepository.findAll({
    orderId: req.params.id,
  });
  success(res, {
    order: result.order,
    dispatch_records: dispatchRecords,
    collision_records: collisionRecords,
  });
});

router.patch("/:id/cancel", (req, res) => {
  const reason = (req.body && req.body.reason) || "customer_cancelled";
  const result = orderService.cancelOrder(req.params.id, reason);
  if (!result.success) return fail(res, result.error, "", 400);
  success(res, result, "order_cancelled");
});

router.post("/:id/start-service", (req, res) => {
  const { worker_id } = req.body || {};
  if (!worker_id) return fail(res, "WORKER_ID_REQUIRED");
  const result = orderService.startService(req.params.id, worker_id);
  if (!result.success) return fail(res, result.error, "", 400);
  success(res, result, "service_started");
});

router.post("/:id/complete-service", (req, res) => {
  const { worker_id, actual_duration_minutes } = req.body || {};
  if (!worker_id) return fail(res, "WORKER_ID_REQUIRED");
  const result = orderService.completeService(
    req.params.id,
    worker_id,
    actual_duration_minutes,
  );
  if (!result.success) return fail(res, result.error, "", 400);
  success(res, result, "service_completed");
});

module.exports = router;
