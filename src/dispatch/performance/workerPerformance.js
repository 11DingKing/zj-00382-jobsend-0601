const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");
const orderRepository = require("../../repositories/orderRepository");
const availabilityRules = require("../rules/availabilityRules");

function computeWorkerPerformance(workerId) {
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
        s + availabilityRules.minutesBetween(r.responded_at, r.dispatched_at)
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

module.exports = { computeWorkerPerformance };
