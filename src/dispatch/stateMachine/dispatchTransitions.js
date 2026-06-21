const orderRepository = require("../../repositories/orderRepository");
const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../../repositories/collisionRecordRepository");
const {
  OrderStatus,
  DispatchResponseStatus,
  isStatusAllowed,
  isTerminalStatus,
  canDispatch,
  canAccept,
  canReject,
  canRedispatch,
} = require("./orderStates");

function recordCollisions(orderId, workerId, reasons, prefix = "") {
  for (const reason of reasons) {
    collisionRecordRepository.create({
      order_id: orderId,
      worker_id: workerId,
      collision_reason: prefix ? `${prefix}_${reason}` : reason,
    });
  }
}

function buildDispatchRecordData({
  orderId,
  workerId,
  isCrossDistrict = false,
  isManualDispatch = false,
  interventionId = null,
  dispatchedAt = null,
  responseStatus = null,
  respondedAt = null,
  isTimeout = 0,
  isActive = 1,
  rejectionReason = null,
  isSuccess = 0,
}) {
  return {
    order_id: orderId,
    worker_id: workerId,
    dispatched_at: dispatchedAt,
    responded_at: respondedAt,
    response_status: responseStatus,
    is_timeout: isTimeout,
    is_cross_district: isCrossDistrict ? 1 : 0,
    is_manual_dispatch: isManualDispatch ? 1 : 0,
    intervention_id: interventionId,
    is_active: isActive,
    rejection_reason: rejectionReason,
    is_success: isSuccess,
  };
}

const dispatchTransition = {
  applyDispatch(
    order,
    worker,
    { isCrossDistrict, isManual = false, interventionId = null } = {},
  ) {
    if (!canDispatch(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS" };
    }

    const now = new Date().toISOString();
    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    const recordData = buildDispatchRecordData({
      orderId: order.id,
      workerId: worker.id,
      isCrossDistrict,
      isManualDispatch: isManual,
      interventionId,
      dispatchedAt: now,
    });
    dispatchRecordRepository.create(recordData);

    const updatedOrder = orderRepository.update(order.id, {
      status: OrderStatus.DISPATCHED,
      assigned_worker_id: worker.id,
      dispatched_at: now,
    });

    return { success: true, order: updatedOrder, dispatchedAt: now };
  },

  applyAccept(order, workerId) {
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    if (!canAccept(order.status)) {
      return { success: false, error: "ORDER_NOT_IN_DISPATCHED_STATUS" };
    }

    const record = dispatchRecordRepository.findLatestForOrderAndWorker(
      order.id,
      workerId,
    );
    if (!record) {
      return { success: false, error: "DISPATCH_RECORD_NOT_FOUND" };
    }
    if (record.response_status) {
      return { success: false, error: "ALREADY_RESPONDED" };
    }
    if (!record.is_active) {
      return { success: false, error: "DISPATCH_RECORD_NOT_ACTIVE" };
    }

    const now = new Date().toISOString();
    dispatchRecordRepository.update(record.id, {
      responded_at: now,
      response_status: DispatchResponseStatus.ACCEPTED,
      is_timeout: 0,
      is_active: 1,
      is_success: 1,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: OrderStatus.ACCEPTED,
      accepted_at: now,
    });

    return { success: true, order: updatedOrder, action: "accepted" };
  },

  applyReject(order, workerId, rejectionReason = "worker_rejected") {
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    if (!canReject(order.status)) {
      return { success: false, error: "ORDER_NOT_IN_DISPATCHED_STATUS" };
    }

    const record = dispatchRecordRepository.findLatestForOrderAndWorker(
      order.id,
      workerId,
    );
    if (!record) {
      return { success: false, error: "DISPATCH_RECORD_NOT_FOUND" };
    }
    if (record.response_status) {
      return { success: false, error: "ALREADY_RESPONDED" };
    }
    if (!record.is_active) {
      return { success: false, error: "DISPATCH_RECORD_NOT_ACTIVE" };
    }

    const now = new Date().toISOString();
    dispatchRecordRepository.update(record.id, {
      responded_at: now,
      response_status: DispatchResponseStatus.REJECTED,
      is_timeout: 0,
      is_active: 0,
      rejection_reason: rejectionReason,
    });

    return { success: true, rejectedAt: now, rejectionReason };
  },

  applyRejectWithCollision(order, workerId, collisionReasons) {
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }

    const record = dispatchRecordRepository.findLatestForOrderAndWorker(
      order.id,
      workerId,
    );
    if (!record) {
      return { success: false, error: "DISPATCH_RECORD_NOT_FOUND" };
    }

    const now = new Date().toISOString();
    recordCollisions(order.id, workerId, collisionReasons, "accept");

    dispatchRecordRepository.update(record.id, {
      responded_at: now,
      response_status: DispatchResponseStatus.REJECTED,
      is_timeout: 0,
      is_active: 0,
      rejection_reason: "collision_on_accept",
    });

    return {
      success: false,
      error: "COLLISION_ON_ACCEPT",
      collisionReasons,
      rejectedAt: now,
    };
  },

  applyRedispatch(order, reason = "timeout") {
    if (!canRedispatch(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS_FOR_REDISPATCH" };
    }

    const now = new Date().toISOString();

    if (order.assigned_worker_id) {
      const record = dispatchRecordRepository.findLatestForOrderAndWorker(
        order.id,
        order.assigned_worker_id,
      );
      if (record && !record.response_status) {
        const respStatus =
          reason === "timeout"
            ? DispatchResponseStatus.TIMEOUT
            : DispatchResponseStatus.REJECTED;
        dispatchRecordRepository.update(record.id, {
          responded_at: now,
          response_status: respStatus,
          is_timeout: reason === "timeout" ? 1 : 0,
          is_active: 0,
          rejection_reason: reason,
        });
      }
    }

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    const newCount = (order.redispatched_count || 0) + 1;
    const updatedOrder = orderRepository.update(order.id, {
      status: OrderStatus.REDISPATCHED,
      redispatched_count: newCount,
      assigned_worker_id: null,
    });

    return {
      success: true,
      order: updatedOrder,
      redispatchedCount: newCount,
      reason,
    };
  },
};

module.exports = {
  dispatchTransition,
  buildDispatchRecordData,
  recordCollisions,
};
