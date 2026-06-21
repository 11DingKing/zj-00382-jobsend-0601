const orderRepository = require("../../repositories/orderRepository");
const workerRepository = require("../../repositories/workerRepository");
const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");
const manualInterventionRepository = require("../../repositories/manualInterventionRepository");
const collisionRecordRepository = require("../../repositories/collisionRecordRepository");
const { districtRepository } = require("../../repositories/districtRepository");

const rules = require("../rules");
const stateMachine = require("../stateMachine");
const dispatchHistory = require("../history/dispatchHistory");
const {
  computeWorkerPerformance,
} = require("../performance/workerPerformance");
const { recordCollisions } = require("../stateMachine/dispatchTransitions");

function nowISO() {
  return new Date().toISOString();
}

function formatCandidate(c) {
  return {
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
  };
}

function formatChosen(c) {
  return {
    worker_id: c.worker.id,
    worker_name: c.worker.name,
    worker_district_name: c.districtName,
    score: Number(c.score.toFixed(2)),
    is_cross_district: !c.isSameDistrict,
    distance_km: Number(c.distanceKm.toFixed(2)),
  };
}

function formatWorkerDispatch(worker, distanceKm, isSameDistrict) {
  return {
    worker_id: worker.id,
    worker_name: worker.name,
    is_cross_district: !isSameDistrict,
    distance_km: Number(distanceKm.toFixed(2)),
  };
}

const dispatchEngine = {
  getDispatchCandidates(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    const skippedIds = dispatchHistory.getSkippedWorkerIdsByOrder(orderId);
    const candidates = rules.scoringRules.getCandidatesWithScores(
      order,
      skippedIds,
    );
    const skippedWorkers =
      manualInterventionRepository.getSkippedWorkersByOrder(orderId);
    const interventions = manualInterventionRepository.findByOrderId(orderId);

    return {
      success: true,
      order,
      candidates: candidates.map(formatCandidate),
      skipped_workers: skippedWorkers,
      intervention_history: interventions,
    };
  },

  dispatchToNext(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (stateMachine.isTerminalStatus(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS" };
    }

    const skippedIds = dispatchHistory.getSkippedWorkerIdsByOrder(orderId);
    const candidates = rules.scoringRules.getCandidatesWithScores(
      order,
      skippedIds,
    );
    const availableCandidates = candidates.filter((c) => c.available);

    if (availableCandidates.length === 0) {
      const blockedWorkers = candidates.filter((c) => !c.available);
      for (const c of blockedWorkers.slice(0, 5)) {
        recordCollisions(order.id, c.worker.id, c.collisionReasons);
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
    const isCrossDistrict = !chosen.isSameDistrict;

    const transitionResult = stateMachine.dispatchTransition.applyDispatch(
      order,
      chosen.worker,
      { isCrossDistrict },
    );
    if (!transitionResult.success) {
      return transitionResult;
    }

    const finalOrder = {
      ...transitionResult.order,
      redispatched_count: order.redispatched_count || 0,
    };

    return {
      success: true,
      order: finalOrder,
      dispatched_to: formatChosen(chosen),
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

    const validated = rules.eligibilityRules.validateWorkerForOrder(
      worker,
      order,
    );
    if (!validated.eligible) {
      for (const err of validated.errors) {
        collisionRecordRepository.create({
          order_id: order.id,
          worker_id: workerId,
          collision_reason: err,
        });
      }
      const firstErr = validated.errors[0];
      if (firstErr === "worker_off_duty") {
        return { success: false, error: "WORKER_OFF_DUTY", collision: true };
      }
      if (firstErr === "worker_skill_mismatch") {
        return {
          success: false,
          error: "WORKER_SKILL_MISMATCH",
          collision: true,
        };
      }
      if (firstErr === "worker_too_far") {
        return {
          success: false,
          error: "WORKER_TOO_FAR",
          collision: true,
          distance_km: Number(validated.distanceKm.toFixed(2)),
          max_allowed_km: validated.maxKm,
        };
      }
    }

    const availability = rules.availabilityRules.checkWorkerAvailability(
      worker,
      order,
    );
    if (!availability.available) {
      recordCollisions(order.id, workerId, availability.reasons);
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

    const transitionResult = stateMachine.dispatchTransition.applyDispatch(
      order,
      worker,
      { isCrossDistrict: !validated.isSameDistrict },
    );
    if (!transitionResult.success) {
      return transitionResult;
    }

    return {
      success: true,
      order: transitionResult.order,
      dispatched_to: formatWorkerDispatch(
        worker,
        validated.distanceKm,
        validated.isSameDistrict,
      ),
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
    if (
      !stateMachine.canAccept(order.status) &&
      !stateMachine.canReject(order.status)
    ) {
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

    if (action === "accept") {
      const availability = rules.availabilityRules.checkWorkerAvailability(
        { id: workerId, max_concurrent: 999 },
        order,
      );
      if (!availability.available) {
        stateMachine.dispatchTransition.applyRejectWithCollision(
          order,
          workerId,
          availability.reasons,
        );
        const nextResult = this.redispatch(orderId, "collision_on_accept");
        return {
          success: false,
          error: "COLLISION_ON_ACCEPT",
          collision_reasons: availability.reasons,
          redispatch_result: nextResult,
        };
      }

      return stateMachine.dispatchTransition.applyAccept(order, workerId);
    }

    if (action === "reject") {
      const rejectionReason = options.rejection_reason || "worker_rejected";
      const rejectResult = stateMachine.dispatchTransition.applyReject(
        order,
        workerId,
        rejectionReason,
      );
      if (!rejectResult.success) {
        return rejectResult;
      }
      return this.redispatch(orderId, rejectionReason);
    }

    return { success: false, error: "INVALID_ACTION" };
  },

  redispatch(orderId, reason = "timeout") {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (!stateMachine.canRedispatch(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS_FOR_REDISPATCH" };
    }

    const redispatchResult = stateMachine.dispatchTransition.applyRedispatch(
      order,
      reason,
    );
    if (!redispatchResult.success) {
      return redispatchResult;
    }

    const newCount = redispatchResult.redispatchedCount;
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

    const validated = rules.eligibilityRules.validateWorkerForOrder(
      worker,
      order,
    );
    if (!validated.eligible) {
      const firstErr = validated.errors[0];
      if (firstErr === "worker_off_duty") {
        return { success: false, error: "WORKER_OFF_DUTY" };
      }
      if (firstErr === "worker_skill_mismatch") {
        return { success: false, error: "WORKER_SKILL_MISMATCH" };
      }
      if (firstErr === "worker_too_far") {
        return {
          success: false,
          error: "WORKER_TOO_FAR",
          distance_km: Number(validated.distanceKm.toFixed(2)),
          max_allowed_km: validated.maxKm,
        };
      }
    }

    const availability = rules.availabilityRules.checkWorkerAvailability(
      worker,
      order,
    );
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

    const now = nowISO();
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

    dispatchRecordRepository.markAllInactiveForOrder(order.id);

    dispatchRecordRepository.create({
      order_id: order.id,
      worker_id: workerId,
      dispatched_at: now,
      response_status: null,
      is_timeout: 0,
      is_cross_district: validated.isSameDistrict ? 0 : 1,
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
      dispatched_to: formatWorkerDispatch(
        worker,
        validated.distanceKm,
        validated.isSameDistrict,
      ),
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

    const now = nowISO();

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

    const skippedIds = dispatchHistory.getSkippedWorkerIdsByOrder(orderId);
    const candidates = rules.scoringRules.getCandidatesWithScores(
      order,
      skippedIds,
    );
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
    if (!stateMachine.canRedispatch(order.status)) {
      return { success: false, error: "INVALID_ORDER_STATUS_FOR_REDISPATCH" };
    }

    const now = nowISO();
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

    const skippedIds = dispatchHistory.getSkippedWorkerIdsByOrder(orderId);
    const candidates = rules.scoringRules.getCandidatesWithScores(
      order,
      skippedIds,
    );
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
      dispatched_to: formatChosen(chosen),
    };
  },

  getWorkerPerformance(workerId) {
    return computeWorkerPerformance(workerId);
  },
};

module.exports = dispatchEngine;
