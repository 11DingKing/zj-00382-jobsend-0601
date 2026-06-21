const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");
const manualInterventionRepository = require("../../repositories/manualInterventionRepository");
const collisionRecordRepository = require("../../repositories/collisionRecordRepository");
const orderRepository = require("../../repositories/orderRepository");

function enrichRecord(record) {
  return {
    ...record,
    is_current: record.is_active === 1,
    is_successful: record.is_success === 1,
  };
}

function buildRounds(historyRecords) {
  const roundsMap = new Map();
  for (const record of historyRecords) {
    const rn = record.round_number;
    if (!roundsMap.has(rn)) {
      roundsMap.set(rn, {
        round_number: rn,
        worker_id: record.worker_id,
        worker_name: record.worker_name,
        dispatched_at: record.dispatched_at,
        responded_at: record.responded_at,
        response_status: record.response_status,
        is_timeout: record.is_timeout === 1,
        rejection_reason: record.rejection_reason,
        is_cross_district: record.is_cross_district === 1,
        is_manual_dispatch: record.is_manual_dispatch === 1,
        is_success: record.is_success === 1,
        is_active: record.is_active === 1,
      });
    }
  }
  return Array.from(roundsMap.values()).sort(
    (a, b) => a.round_number - b.round_number,
  );
}

function buildAssignee(record) {
  if (!record) return null;
  return {
    worker_id: record.worker_id,
    worker_name: record.worker_name,
    worker_district_name: record.worker_district_name,
    dispatched_at: record.dispatched_at,
    responded_at: record.responded_at,
    response_status: record.response_status,
    round_number: record.round_number,
    is_manual_dispatch: record.is_manual_dispatch === 1,
  };
}

const dispatchHistory = {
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

    const enrichedHistory = dispatchHistory.map(enrichRecord);
    const rounds = buildRounds(dispatchHistory);

    return {
      success: true,
      order,
      current_assignee: buildAssignee(currentDispatch),
      final_assignee: (() => {
        if (!successfulDispatch) return null;
        const a = buildAssignee(successfulDispatch);
        a.accepted_at = successfulDispatch.responded_at;
        return a;
      })(),
      dispatch_rounds: rounds,
      dispatch_history: enrichedHistory,
      total_rounds: rounds.length,
      has_redispatched: rounds.length > 1,
      interventions,
      collision_records: collisionRecords,
    };
  },

  getSkippedWorkerIdsByOrder(orderId) {
    const skipped =
      manualInterventionRepository.getSkippedWorkersByOrder(orderId);
    return new Set(skipped.map((s) => s.worker_id));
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
};

module.exports = dispatchHistory;
