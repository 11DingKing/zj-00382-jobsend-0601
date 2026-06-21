const workerRepository = require("../repositories/workerRepository");
const orderRepository = require("../repositories/orderRepository");
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");
const manualInterventionRepository = require("../repositories/manualInterventionRepository");
const { districtRepository } = require("../repositories/districtRepository");

const MAX_CROSS_DISTRICT_KM = 15;

function getWorkerPerformance(workerId) {
  const records = dispatchRecordRepository.findByWorkerId(workerId);
  const totalDispatched = records.length;
  const accepted = records.filter(
    (r) => r.response_status === "accepted",
  ).length;
  const rejected = records.filter(
    (r) => r.response_status === "rejected",
  ).length;
  const timeout = records.filter((r) => r.is_timeout).length;
  const singleAttemptAcceptanceRate =
    totalDispatched > 0 ? (accepted / totalDispatched) * 100 : 0;

  const successfulRecords = records.filter((r) => r.is_success === 1);
  const finalSuccessCount = successfulRecords.length;

  const completedOrders = orderRepository.findAll({
    workerId,
    status: "completed",
  });
  const totalCompleted = completedOrders.length;

  const avgResponseMinutes = (() => {
    const acceptedOnes = successfulRecords.filter(
      (r) =>
        r.response_status === "accepted" && r.dispatched_at && r.responded_at,
    );
    if (!acceptedOnes.length) return 0;
    const total = acceptedOnes.reduce((s, r) => {
      return (
        s +
        Math.abs(new Date(r.responded_at) - new Date(r.dispatched_at)) / 60000
      );
    }, 0);
    return total / acceptedOnes.length;
  })();

  const avgServiceMinutes = (() => {
    const withDuration = completedOrders.filter(
      (o) => o.actual_duration_minutes,
    );
    if (!withDuration.length) return 0;
    const total = withDuration.reduce(
      (s, o) => s + o.actual_duration_minutes,
      0,
    );
    return total / withDuration.length;
  })();

  return {
    total_dispatched: totalDispatched,
    total_accepted: accepted,
    total_rejected: rejected,
    total_timeout: timeout,
    single_attempt_acceptance_rate: Number(
      singleAttemptAcceptanceRate.toFixed(2),
    ),
    acceptance_rate: Number(singleAttemptAcceptanceRate.toFixed(2)),
    final_success_count: finalSuccessCount,
    total_completed_orders: totalCompleted,
    avg_response_minutes: Number(avgResponseMinutes.toFixed(2)),
    avg_service_minutes: Number(avgServiceMinutes.toFixed(2)),
  };
}

function minutesBetween(isoA, isoB) {
  return Math.abs(new Date(isoA) - new Date(isoB)) / (1000 * 60);
}

function isOverlapping(
  orderAStart,
  orderADuration,
  orderBStart,
  orderBDuration,
  bufferMinutes = 15,
) {
  const aStart = new Date(orderAStart).getTime();
  const aEnd = aStart + orderADuration * 60 * 1000 + bufferMinutes * 60 * 1000;
  const bStart = new Date(orderBStart).getTime() - bufferMinutes * 60 * 1000;
  const bEnd = bStart + orderBDuration * 60 * 1000 + bufferMinutes * 60 * 1000;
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

  const pendingDispatches = dispatchRecordRepository
    .findByWorkerId(worker.id)
    .filter((r) => !r.response_status && r.order_id !== newOrder.id);
  if (pendingDispatches.length > 0) {
    for (const pd of pendingDispatches) {
      const pendingOrder = orderRepository.findById(pd.order_id);
      if (
        pendingOrder &&
        isOverlapping(
          newOrder.expected_start_time,
          newOrder.service_duration_minutes,
          pendingOrder.expected_start_time,
          pendingOrder.service_duration_minutes,
        )
      ) {
        reasons.push("worker_has_pending_overlapping_dispatch");
        break;
      }
    }
  }

  return { available: reasons.length === 0, reasons };
}

function scoreCandidates(candidates, order, skippedWorkerIds = new Set()) {
  const dispatchedWorkerIds = new Set(
    dispatchRecordRepository.findByOrderId(order.id).map((r) => r.worker_id),
  );
  const rejectedWorkerIds = new Set(
    dispatchRecordRepository.findRejectedWorkerIdsByOrderId(order.id),
  );

  const scored = candidates
    .filter((w) => !dispatchedWorkerIds.has(w.id))
    .filter((w) => !rejectedWorkerIds.has(w.id))
    .map((w) => {
      const currentLoad = getWorkerCurrentLoad(w.id, order.id);
      const saturationRatio =
        w.max_concurrent > 0 ? currentLoad / w.max_concurrent : 1;
      const skills = w.skills || [];
      const exactSkillMatch = skills.includes(order.service_type) ? 1 : 0;
      const skillCountBonus = skills.length > 0 ? 1 / skills.length : 0;

      const distanceKm = w.distance_km || 0;
      const isSameDistrict = w.is_same_district;

      const distancePenalty = isSameDistrict ? 0 : Math.min(distanceKm * 3, 40);
      const sameDistrictBonus = isSameDistrict ? 20 : 0;

      const availability = checkWorkerAvailability(w, order);

      const performance = getWorkerPerformance(w.id);
      const acceptanceBonus = (performance.acceptance_rate / 100) * 30;
      const speedBonus =
        performance.avg_response_minutes > 0
          ? Math.max(0, 20 - performance.avg_response_minutes)
          : 10;
      const experienceBonus = Math.min(
        performance.total_completed_orders * 0.5,
        20,
      );

      const isSkipped = skippedWorkerIds.has(w.id);

      const score =
        exactSkillMatch * 100 +
        sameDistrictBonus +
        (1 - saturationRatio) * 50 +
        skillCountBonus * 10 -
        distancePenalty +
        acceptanceBonus +
        speedBonus +
        experienceBonus -
        (availability.available ? 0 : 1000) -
        (isSkipped ? 500 : 0);

      return {
        worker: w,
        score,
        saturationRatio,
        currentLoad,
        maxLoad: w.max_concurrent,
        available: availability.available,
        collisionReasons: availability.reasons,
        distanceKm,
        isSameDistrict,
        districtName: w.district_name,
        isSkipped,
        performance,
      };
    });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function getCandidatesWithScores(order, skippedWorkerIds = new Set()) {
  const candidates = workerRepository.findEligibleForDispatch(
    order.district_id,
    order.service_type,
    MAX_CROSS_DISTRICT_KM,
  );
  return scoreCandidates(candidates, order, skippedWorkerIds);
}

function getSkippedWorkerIdsByOrder(orderId) {
  const skipped =
    manualInterventionRepository.getSkippedWorkersByOrder(orderId);
  return new Set(skipped.map((s) => s.worker_id));
}

const dispatchService = {
  getDispatchCandidates(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const skippedIds = getSkippedWorkerIdsByOrder(orderId);
    const candidates = getCandidatesWithScores(order, skippedIds);
    const skippedWorkers =
      manualInterventionRepository.getSkippedWorkersByOrder(orderId);
    const interventions = manualInterventionRepository.findByOrderId(orderId);

    return {
      success: true,
      order,
      candidates: candidates.map((c) => ({
        worker_id: c.worker.id,
        worker_name: c.worker.name,
        worker_phone: c.worker.phone,
        worker_district_id: c.worker.district_id,
        worker_district_name: c.districtName,
        skills: c.worker.skills || [],
        score: Number(c.score.toFixed(2)),
        saturation_ratio: Number(c.saturationRatio.toFixed(2)),
        current_load: c.currentLoad,
        max_load: c.maxLoad,
        available: c.available,
        collision_reasons: c.collisionReasons,
        distance_km: Number(c.distanceKm.toFixed(2)),
        is_same_district: c.isSameDistrict,
        is_skipped: c.isSkipped,
        performance: c.performance,
      })),
      skipped_workers: skippedWorkers,
      intervention_history: interventions,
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
      const allWorkers = candidates.length;
      const sameDistrictAvailable = candidates.filter(
        (c) => c.isSameDistrict && c.available,
      ).length;
      const crossDistrictAvailable = candidates.filter(
        (c) => !c.isSameDistrict && c.available,
      ).length;
      return {
        success: false,
        error: "NO_AVAILABLE_WORKER",
        collision_count: blockedWorkers.reduce(
          (s, c) => s + c.collisionReasons.length,
          0,
        ),
        debug: {
          total_eligible: allWorkers,
          same_district_available: sameDistrictAvailable,
          cross_district_available: crossDistrictAvailable,
        },
      };
    }

    const chosen = availableCandidates[0];
    const now = new Date().toISOString();
    const isCrossDistrict = !chosen.isSameDistrict;

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: chosen.worker.id,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
      is_cross_district: isCrossDistrict ? 1 : 0,
      is_active: 1,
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
        worker_district_name: chosen.districtName,
        score: Number(chosen.score.toFixed(2)),
        is_cross_district: isCrossDistrict,
        distance_km: Number(chosen.distanceKm.toFixed(2)),
      },
    };
  },

  dispatchToSpecificWorker(orderId, workerId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const worker = workerRepository.findByIdWithDistrict(
      workerId,
      order.district_id,
    );
    if (!worker) {
      return { success: false, error: "WORKER_NOT_FOUND" };
    }
    if (worker.status !== "on_duty") {
      collisionRecordRepository.create({
        order_id: order.id,
        worker_id: workerId,
        collision_reason: "worker_off_duty",
      });
      return {
        success: false,
        error: "WORKER_OFF_DUTY",
        collision: true,
      };
    }
    if (!worker.skills || !worker.skills.includes(order.service_type)) {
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

    const distanceKm = districtRepository.getDistanceKm(
      order.district_id,
      worker.district_id,
    );
    const isSameDistrict = worker.district_id === order.district_id;
    if (!isSameDistrict && distanceKm > MAX_CROSS_DISTRICT_KM) {
      collisionRecordRepository.create({
        order_id: order.id,
        worker_id: workerId,
        collision_reason: "worker_too_far",
      });
      return {
        success: false,
        error: "WORKER_TOO_FAR",
        collision: true,
        distance_km: Number(distanceKm.toFixed(2)),
        max_allowed_km: MAX_CROSS_DISTRICT_KM,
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

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: workerId,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
      is_cross_district: isSameDistrict ? 0 : 1,
      is_active: 1,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: "dispatched",
      assigned_worker_id: workerId,
      dispatched_at: now,
    });

    return {
      success: true,
      order: updatedOrder,
      dispatched_to: {
        worker_id: workerId,
        worker_name: worker.name,
        is_cross_district: !isSameDistrict,
        distance_km: Number(distanceKm.toFixed(2)),
      },
    };
  },

  workerRespond(orderId, workerId, action, options = {}) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    if (!["dispatched", "redispatched"].includes(order.status)) {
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
    if (!record.is_active) {
      return { success: false, error: "DISPATCH_RECORD_NOT_ACTIVE" };
    }

    const now = new Date().toISOString();

    if (action === "accept") {
      const availability = checkWorkerAvailability(
        { id: workerId, max_concurrent: 99 },
        order,
      );
      if (!availability.available) {
        for (const reason of availability.reasons) {
          collisionRecordRepository.create({
            order_id: order.id,
            worker_id: workerId,
            collision_reason: "accept_" + reason,
          });
        }
        dispatchRecordRepository.update(record.id, {
          responded_at: now,
          response_status: "rejected",
          is_timeout: 0,
          is_active: 0,
          rejection_reason: "collision_on_accept",
        });
        const nextResult = this.redispatch(orderId, "collision_on_accept");
        return {
          success: false,
          error: "COLLISION_ON_ACCEPT",
          collision_reasons: availability.reasons,
          redispatch_result: nextResult,
        };
      }

      dispatchRecordRepository.update(record.id, {
        responded_at: now,
        response_status: "accepted",
        is_timeout: 0,
        is_active: 1,
        is_success: 1,
      });
      const updatedOrder = orderRepository.update(order.id, {
        status: "accepted",
        accepted_at: now,
      });
      return { success: true, order: updatedOrder, action: "accepted" };
    }

    if (action === "reject") {
      const rejectionReason = options.rejection_reason || "worker_rejected";
      dispatchRecordRepository.update(record.id, {
        responded_at: now,
        response_status: "rejected",
        is_timeout: 0,
        is_active: 0,
        rejection_reason: rejectionReason,
      });
      return this.redispatch(orderId, rejectionReason);
    }

    return { success: false, error: "INVALID_ACTION" };
  },

  redispatch(orderId, reason = "timeout") {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (["completed", "cancelled", "in_service"].includes(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS_FOR_REDISPATCH" };
    }

    const now = new Date().toISOString();
    if (order.assigned_worker_id) {
      const record = dispatchRecordRepository.findLatestForOrderAndWorker(
        order.id,
        order.assigned_worker_id,
      );
      if (record && !record.response_status) {
        dispatchRecordRepository.update(record.id, {
          responded_at: now,
          response_status: "timeout",
          is_timeout: reason === "timeout" ? 1 : 0,
          is_active: 0,
          rejection_reason: reason,
        });
      }
    }

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    const newCount = (order.redispatched_count || 0) + 1;
    orderRepository.update(order.id, {
      status: "redispatched",
      redispatched_count: newCount,
      assigned_worker_id: null,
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

  manualAssignWorker(orderId, workerId, options = {}) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const worker = workerRepository.findByIdWithDistrict(
      workerId,
      order.district_id,
    );
    if (!worker) {
      return { success: false, error: "WORKER_NOT_FOUND" };
    }
    if (worker.status !== "on_duty") {
      return { success: false, error: "WORKER_OFF_DUTY" };
    }
    if (!worker.skills || !worker.skills.includes(order.service_type)) {
      return { success: false, error: "WORKER_SKILL_MISMATCH" };
    }

    const distanceKm = districtRepository.getDistanceKm(
      order.district_id,
      worker.district_id,
    );
    const isSameDistrict = worker.district_id === order.district_id;
    if (!isSameDistrict && distanceKm > MAX_CROSS_DISTRICT_KM) {
      return {
        success: false,
        error: "WORKER_TOO_FAR",
        distance_km: Number(distanceKm.toFixed(2)),
        max_allowed_km: MAX_CROSS_DISTRICT_KM,
      };
    }

    const availability = checkWorkerAvailability(worker, order);
    if (!availability.available && !options.force) {
      return {
        success: false,
        error: "WORKER_NOT_AVAILABLE",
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
    const beforeWorkerId = order.assigned_worker_id || null;

    if (beforeWorkerId) {
      const oldRecord = dispatchRecordRepository.findLatestForOrderAndWorker(
        order.id,
        beforeWorkerId,
      );
      if (oldRecord && !oldRecord.response_status) {
        dispatchRecordRepository.update(oldRecord.id, {
          responded_at: now,
          response_status: "rejected",
          is_timeout: 0,
          is_active: 0,
          rejection_reason: options.reason || "manual_reassign",
        });
      }
    }

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    const intervention = manualInterventionRepository.create({
      order_id: orderId,
      intervention_type: "manual_assign",
      dispatcher_name: options.dispatcher_name || null,
      reason: options.reason || "手动指定家政员",
      before_worker_id: beforeWorkerId,
      after_worker_id: workerId,
      created_at: now,
    });

    orderRepository.markManualIntervention(orderId);

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: workerId,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
      is_cross_district: isSameDistrict ? 0 : 1,
      is_manual_dispatch: 1,
      intervention_id: intervention.id,
      is_active: 1,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: "dispatched",
      assigned_worker_id: workerId,
      dispatched_at: now,
    });

    return {
      success: true,
      order: updatedOrder,
      intervention,
      dispatched_to: {
        worker_id: workerId,
        worker_name: worker.name,
        is_cross_district: !isSameDistrict,
        distance_km: Number(distanceKm.toFixed(2)),
      },
    };
  },

  skipWorker(orderId, workerId, options = {}) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const worker = workerRepository.findById(workerId);
    if (!worker) {
      return { success: false, error: "WORKER_NOT_FOUND" };
    }

    const now = new Date().toISOString();

    const intervention = manualInterventionRepository.create({
      order_id: orderId,
      intervention_type: "skip_worker",
      dispatcher_name: options.dispatcher_name || null,
      reason: options.reason || "跳过该家政员",
      before_worker_id: workerId,
      after_worker_id: null,
      created_at: now,
    });

    orderRepository.markManualIntervention(orderId);

    manualInterventionRepository.createSkippedWorker({
      order_id: orderId,
      worker_id: workerId,
      intervention_id: intervention.id,
      skip_reason: options.reason || "跳过该家政员",
      created_at: now,
    });

    const skippedIds = getSkippedWorkerIdsByOrder(orderId);
    const candidates = getCandidatesWithScores(order, skippedIds);
    const availableCandidates = candidates.filter((c) => c.available);

    return {
      success: true,
      intervention,
      skipped_worker: {
        worker_id: workerId,
        worker_name: worker.name,
        skip_reason: options.reason || "跳过该家政员",
      },
      remaining_candidates: availableCandidates.length,
      total_candidates: candidates.length,
    };
  },

  manualRedispatch(orderId, options = {}) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (["completed", "cancelled", "in_service"].includes(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS_FOR_REDISPATCH" };
    }

    const now = new Date().toISOString();
    const beforeWorkerId = order.assigned_worker_id || null;
    const rejectionReason = options.reason || "manual_redispatch";

    if (order.assigned_worker_id) {
      const record = dispatchRecordRepository.findLatestForOrderAndWorker(
        order.id,
        order.assigned_worker_id,
      );
      if (record && !record.response_status) {
        dispatchRecordRepository.update(record.id, {
          responded_at: now,
          response_status: "rejected",
          is_timeout: 0,
          is_active: 0,
          rejection_reason: rejectionReason,
        });
      }
    }

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    const newCount = (order.redispatched_count || 0) + 1;
    orderRepository.update(order.id, {
      status: "redispatched",
      redispatched_count: newCount,
      assigned_worker_id: null,
    });

    const skippedIds = getSkippedWorkerIdsByOrder(orderId);
    const candidates = getCandidatesWithScores(order, skippedIds);
    const availableCandidates = candidates.filter((c) => c.available);

    if (availableCandidates.length === 0) {
      return {
        success: false,
        error: "NO_AVAILABLE_WORKER",
        redispatched: true,
        redispatched_count: newCount,
        total_candidates: candidates.length,
      };
    }

    const chosen = availableCandidates[0];
    const isCrossDistrict = !chosen.isSameDistrict;

    const intervention = manualInterventionRepository.create({
      order_id: orderId,
      intervention_type: "manual_redispatch",
      dispatcher_name: options.dispatcher_name || null,
      reason: rejectionReason,
      before_worker_id: beforeWorkerId,
      after_worker_id: chosen.worker.id,
      created_at: now,
    });

    orderRepository.markManualIntervention(orderId);

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: chosen.worker.id,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
      is_cross_district: isCrossDistrict ? 1 : 0,
      is_manual_dispatch: 1,
      intervention_id: intervention.id,
      is_active: 1,
    });

    const updatedOrder = orderRepository.update(order.id, {
      status: "dispatched",
      assigned_worker_id: chosen.worker.id,
      dispatched_at: now,
      redispatched_count: newCount,
    });

    return {
      success: true,
      order: updatedOrder,
      intervention,
      redispatched: true,
      redispatched_count: newCount,
      dispatched_to: {
        worker_id: chosen.worker.id,
        worker_name: chosen.worker.name,
        worker_district_name: chosen.districtName,
        score: Number(chosen.score.toFixed(2)),
        is_cross_district: isCrossDistrict,
        distance_km: Number(chosen.distanceKm.toFixed(2)),
      },
    };
  },

  getInterventionHistory(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const interventions = manualInterventionRepository.findByOrderId(orderId);
    const enriched = interventions.map((mi) => {
      const skipped =
        manualInterventionRepository.getSkippedWorkersByIntervention(mi.id);
      return { ...mi, skipped_workers: skipped };
    });
    return {
      success: true,
      order,
      interventions: enriched,
      total: enriched.length,
    };
  },

  listInterventions(options = {}) {
    const interventions = manualInterventionRepository.findAll(options);
    return {
      success: true,
      interventions,
      total: interventions.length,
    };
  },

  getOrderDispatchDetail(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }

    const currentDispatch =
      dispatchRecordRepository.findActiveByOrderId(orderId);
    const successfulDispatch =
      dispatchRecordRepository.findSuccessfulByOrderId(orderId);
    const dispatchHistory =
      dispatchRecordRepository.findHistoryByOrderId(orderId);
    const interventions = manualInterventionRepository.findByOrderId(orderId);
    const collisionRecords = collisionRecordRepository.findAll({
      orderId,
    });

    const enrichedHistory = dispatchHistory.map((record) => ({
      ...record,
      is_current: record.is_active === 1,
      is_successful: record.is_success === 1,
    }));

    let currentAssignee = null;
    if (currentDispatch) {
      currentAssignee = {
        worker_id: currentDispatch.worker_id,
        worker_name: currentDispatch.worker_name,
        worker_district_name: currentDispatch.worker_district_name,
        dispatched_at: currentDispatch.dispatched_at,
        responded_at: currentDispatch.responded_at,
        response_status: currentDispatch.response_status,
        round_number: currentDispatch.round_number,
        is_manual_dispatch: currentDispatch.is_manual_dispatch === 1,
      };
    }

    let finalAssignee = null;
    if (successfulDispatch) {
      finalAssignee = {
        worker_id: successfulDispatch.worker_id,
        worker_name: successfulDispatch.worker_name,
        worker_district_name: successfulDispatch.worker_district_name,
        dispatched_at: successfulDispatch.dispatched_at,
        responded_at: successfulDispatch.responded_at,
        accepted_at: successfulDispatch.responded_at,
        round_number: successfulDispatch.round_number,
      };
    }

    const rounds = [];
    for (let i = 1; i <= dispatchHistory.length; i++) {
      const roundRecords = dispatchHistory.filter((r) => r.round_number === i);
      if (roundRecords.length > 0) {
        const roundRecord = roundRecords[0];
        rounds.push({
          round_number: i,
          worker_id: roundRecord.worker_id,
          worker_name: roundRecord.worker_name,
          dispatched_at: roundRecord.dispatched_at,
          responded_at: roundRecord.responded_at,
          response_status: roundRecord.response_status,
          is_timeout: roundRecord.is_timeout === 1,
          rejection_reason: roundRecord.rejection_reason,
          is_cross_district: roundRecord.is_cross_district === 1,
          is_manual_dispatch: roundRecord.is_manual_dispatch === 1,
          is_success: roundRecord.is_success === 1,
          is_active: roundRecord.is_active === 1,
        });
      }
    }

    return {
      success: true,
      order,
      current_assignee: currentAssignee,
      final_assignee: finalAssignee,
      dispatch_rounds: rounds,
      dispatch_history: enrichedHistory,
      total_rounds: rounds.length,
      has_redispatched: rounds.length > 1,
      interventions,
      collision_records: collisionRecords,
    };
  },
};

module.exports = dispatchService;
