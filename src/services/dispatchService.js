const workerRepository = require("../repositories/workerRepository");
const orderRepository = require("../repositories/orderRepository");
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");

function minutesBetween(isoA, isoB) {
  return Math.abs(new Date(isoA) - new Date(isoB)) / (1000 * 60);
}

function isOverlapping(
  orderAStart,
  orderADuration,
  orderBStart,
  orderBDuration,
) {
  const aStart = new Date(orderAStart).getTime();
  const aEnd = aStart + orderADuration * 60 * 1000;
  const bStart = new Date(orderBStart).getTime();
  const bEnd = bStart + orderBDuration * 60 * 1000;
  return aStart < bEnd && bStart < aEnd;
}

function getWorkerCurrentLoad(workerId, excludeOrderId = null) {
  const active = orderRepository.findActiveOrdersByWorker(workerId);
  return active.filter((o) => !excludeOrderId || o.id !== excludeOrderId)
    .length;
}

function checkWorkerAvailability(worker, newOrder) {
  const reasons = [];
  const activeOrders = orderRepository.findActiveOrdersByWorker(worker.id);

  if (activeOrders.length >= worker.max_concurrent) {
    reasons.push("worker_exceeded_max_concurrent");
  }

  for (const active of activeOrders) {
    if (active.id === newOrder.id) continue;
    if (
      isOverlapping(
        newOrder.expected_start_time,
        newOrder.service_duration_minutes,
        active.expected_start_time,
        active.service_duration_minutes,
      )
    ) {
      reasons.push("worker_has_overlapping_order");
      break;
    }
  }

  return { available: reasons.length === 0, reasons };
}

function getCandidatesWithScores(order) {
  const candidates = workerRepository.findEligibleForDispatch(
    order.district_id,
    order.service_type,
  );

  const dispatchedWorkerIds = new Set(
    dispatchRecordRepository.findByOrderId(order.id).map((r) => r.worker_id),
  );

  const scored = candidates
    .filter((w) => !dispatchedWorkerIds.has(w.id))
    .map((w) => {
      const currentLoad = getWorkerCurrentLoad(w.id, order.id);
      const saturationRatio =
        w.max_concurrent > 0 ? currentLoad / w.max_concurrent : 1;
      const skills = w.skills || [];
      const exactSkillMatch = skills.includes(order.service_type) ? 1 : 0;
      const skillCountBonus = skills.length > 0 ? 1 / skills.length : 0;

      const availability = checkWorkerAvailability(w, order);

      const score =
        exactSkillMatch * 100 +
        (1 - saturationRatio) * 50 +
        skillCountBonus * 10 -
        (availability.available ? 0 : 1000);

      return {
        worker: w,
        score,
        saturationRatio,
        currentLoad,
        maxLoad: w.max_concurrent,
        available: availability.available,
        collisionReasons: availability.reasons,
      };
    });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

const dispatchService = {
  getDispatchCandidates(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const candidates = getCandidatesWithScores(order);
    return {
      success: true,
      order,
      candidates: candidates.map((c) => ({
        worker_id: c.worker.id,
        worker_name: c.worker.name,
        score: Number(c.score.toFixed(2)),
        saturation_ratio: Number(c.saturationRatio.toFixed(2)),
        current_load: c.currentLoad,
        max_load: c.maxLoad,
        available: c.available,
        collision_reasons: c.collisionReasons,
      })),
    };
  },

  dispatchToNext(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (["completed", "cancelled", "in_service"].includes(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS" };
    }

    const candidates = getCandidatesWithScores(order);
    const availableCandidates = candidates.filter((c) => c.available);

    if (availableCandidates.length === 0) {
      const blockedWorkers = candidates.filter((c) => !c.available);
      for (const c of blockedWorkers.slice(0, 5)) {
        for (const reason of c.collisionReasons) {
          collisionRecordRepository.create({
            order_id: order.id,
            worker_id: c.worker.id,
            collision_reason: reason,
          });
        }
      }
      return {
        success: false,
        error: "NO_AVAILABLE_WORKER",
        collision_count: blockedWorkers.reduce(
          (s, c) => s + c.collisionReasons.length,
          0,
        ),
      };
    }

    const chosen = availableCandidates[0];
    const now = new Date().toISOString();

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: chosen.worker.id,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: "dispatched",
      assigned_worker_id: chosen.worker.id,
      dispatched_at: now,
      redispatched_count: order.redispatched_count || 0,
    });

    return {
      success: true,
      order: updatedOrder,
      dispatched_to: {
        worker_id: chosen.worker.id,
        worker_name: chosen.worker.name,
        score: Number(chosen.score.toFixed(2)),
      },
    };
  },

  dispatchToSpecificWorker(orderId, workerId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const worker = workerRepository.findById(workerId);
    if (!worker) {
      return { success: false, error: "WORKER_NOT_FOUND" };
    }
    if (worker.district_id !== order.district_id) {
      collisionRecordRepository.create({
        order_id: order.id,
        worker_id: workerId,
        collision_reason: "worker_not_in_district",
      });
      return {
        success: false,
        error: "WORKER_NOT_IN_DISTRICT",
        collision: true,
      };
    }
    if (!worker.skills.includes(order.service_type)) {
      collisionRecordRepository.create({
        order_id: order.id,
        worker_id: workerId,
        collision_reason: "worker_skill_mismatch",
      });
      return {
        success: false,
        error: "WORKER_SKILL_MISMATCH",
        collision: true,
      };
    }

    const availability = checkWorkerAvailability(worker, order);
    if (!availability.available) {
      for (const reason of availability.reasons) {
        collisionRecordRepository.create({
          order_id: order.id,
          worker_id: workerId,
          collision_reason: reason,
        });
      }
      return {
        success: false,
        error: "WORKER_NOT_AVAILABLE",
        collision: true,
        collision_reasons: availability.reasons,
      };
    }

    const existing = dispatchRecordRepository.findLatestForOrderAndWorker(
      orderId,
      workerId,
    );
    if (existing && !existing.response_status) {
      return { success: false, error: "WORKER_ALREADY_DISPATCHED" };
    }

    const now = new Date().toISOString();
    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: workerId,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: "dispatched",
      assigned_worker_id: workerId,
      dispatched_at: now,
    });

    return {
      success: true,
      order: updatedOrder,
      dispatched_to: { worker_id: workerId, worker_name: worker.name },
    };
  },

  workerRespond(orderId, workerId, action) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    if (order.status !== "dispatched") {
      return { success: false, error: "ORDER_NOT_IN_DISPATCHED_STATUS" };
    }

    const record = dispatchRecordRepository.findLatestForOrderAndWorker(
      orderId,
      workerId,
    );
    if (!record) {
      return { success: false, error: "DISPATCH_RECORD_NOT_FOUND" };
    }
    if (record.response_status) {
      return { success: false, error: "ALREADY_RESPONDED" };
    }

    const now = new Date().toISOString();

    if (action === "accept") {
      dispatchRecordRepository.update(record.id, {
        responded_at: now,
        response_status: "accepted",
        is_timeout: 0,
      });
      const updatedOrder = orderRepository.update(order.id, {
        status: "accepted",
        accepted_at: now,
      });
      return { success: true, order: updatedOrder, action: "accepted" };
    }

    if (action === "reject") {
      dispatchRecordRepository.update(record.id, {
        responded_at: now,
        response_status: "rejected",
        is_timeout: 0,
      });
      return this.redispatch(orderId, "worker_rejected");
    }

    return { success: false, error: "INVALID_ACTION" };
  },

  redispatch(orderId, reason = "timeout") {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }

    const now = new Date().toISOString();
    if (reason === "timeout" && order.assigned_worker_id) {
      const record = dispatchRecordRepository.findLatestForOrderAndWorker(
        order.id,
        order.assigned_worker_id,
      );
      if (record && !record.response_status) {
        dispatchRecordRepository.update(record.id, {
          responded_at: now,
          response_status: "timeout",
          is_timeout: 1,
        });
      }
    }

    const newCount = (order.redispatched_count || 0) + 1;
    orderRepository.update(order.id, {
      status: "redispatched",
      redispatched_count: newCount,
    });

    const nextResult = this.dispatchToNext(orderId);
    if (nextResult.success) {
      orderRepository.update(nextResult.order.id, {
        redispatched_count: newCount,
      });
    }
    return {
      ...nextResult,
      redispatched: true,
      redispatched_count: newCount,
      reason,
    };
  },

  processTimeoutDispatches(timeoutMinutes = 10) {
    const cutoff = new Date(
      Date.now() - timeoutMinutes * 60 * 1000,
    ).toISOString();
    const candidates = orderRepository.findDispatchedOrdersBefore(cutoff);
    const processed = [];

    for (const order of candidates) {
      if (order.assigned_worker_id) {
        const record = dispatchRecordRepository.findLatestForOrderAndWorker(
          order.id,
          order.assigned_worker_id,
        );
        if (record && !record.response_status) {
          const result = this.redispatch(order.id, "timeout");
          processed.push({
            order_id: order.id,
            order_no: order.order_no,
            result,
          });
        }
      }
    }
    return { total: candidates.length, processed };
  },
};

module.exports = dispatchService;
