const orderRepository = require("../../repositories/orderRepository");
const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");

const CollisionReason = Object.freeze({
  MAX_CONCURRENT_EXCEEDED: "worker_exceeded_max_concurrent",
  OVERLAPPING_ACTIVE_ORDER: "worker_has_overlapping_order",
  OVERLAPPING_PENDING_DISPATCH: "worker_has_pending_overlapping_dispatch",
});

const DEFAULT_BUFFER_MINUTES = 15;

function msBetween(isoA, isoB) {
  return Math.abs(new Date(isoA) - new Date(isoB));
}

function minutesBetween(isoA, isoB) {
  return msBetween(isoA, isoB) / (1000 * 60);
}

function isOverlapping(
  orderAStart,
  orderADuration,
  orderBStart,
  orderBDuration,
  bufferMinutes = DEFAULT_BUFFER_MINUTES,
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

const availabilityRules = {
  DEFAULT_BUFFER_MINUTES,
  CollisionReason,
  msBetween,
  minutesBetween,
  isOverlapping,
  getWorkerCurrentLoad,

  checkWorkerAvailability(worker, newOrder) {
    const reasons = [];
    const activeOrders = orderRepository.findActiveOrdersByWorker(worker.id);

    if (activeOrders.length >= worker.max_concurrent) {
      reasons.push(CollisionReason.MAX_CONCURRENT_EXCEEDED);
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
        reasons.push(CollisionReason.OVERLAPPING_ACTIVE_ORDER);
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
          reasons.push(CollisionReason.OVERLAPPING_PENDING_DISPATCH);
          break;
        }
      }
    }

    return { available: reasons.length === 0, reasons };
  },
};

module.exports = availabilityRules;
