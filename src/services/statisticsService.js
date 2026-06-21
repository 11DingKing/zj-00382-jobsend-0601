const orderRepository = require("../repositories/orderRepository");
const districtRepository =
  require("../repositories/districtRepository").districtRepository;
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");
const manualInterventionRepository = require("../repositories/manualInterventionRepository");
const db = require("../db/connection");

function msBetween(isoA, isoB) {
  return Math.abs(new Date(isoB) - new Date(isoA));
}

function average(arr) {
  if (!arr.length) return 0;
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

const statisticsService = {
  getOverallStatistics() {
    const allOrders = orderRepository.findAll();
    const districtCounts = orderRepository.getDistrictOrderCounts();
    const collisionCount = orderRepository.getCollisionCount();
    const dispatchStats = orderRepository.getTotalDispatchedAndAccepted();
    const crossDistrictStats = dispatchRecordRepository.getCrossDistrictStats();

    const statusBreakdown = {};
    for (const o of allOrders) {
      statusBreakdown[o.status] = (statusBreakdown[o.status] || 0) + 1;
    }

    const totalOrders = allOrders.length;
    const totalCompleted = allOrders.filter(
      (o) => o.status === "completed",
    ).length;
    const totalCancelled = allOrders.filter(
      (o) => o.status === "cancelled",
    ).length;
    const completionRate =
      totalOrders > 0 ? (totalCompleted / totalOrders) * 100 : 0;

    const allDispatchRecords = db
      .prepare(
        `
      SELECT dr.*, o.created_at AS order_created_at
      FROM dispatch_records dr
      JOIN orders o ON dr.order_id = o.id
      ORDER BY dr.dispatched_at
    `,
      )
      .all();

    const successfulRecords = allDispatchRecords.filter(
      (r) => r.is_success === 1,
    );
    const orderIdToFirstDispatch = {};
    for (const r of allDispatchRecords) {
      if (
        !orderIdToFirstDispatch[r.order_id] ||
        new Date(r.dispatched_at) <
          new Date(orderIdToFirstDispatch[r.order_id].dispatched_at)
      ) {
        orderIdToFirstDispatch[r.order_id] = r;
      }
    }

    const dispatchToAcceptMinutes = [];
    const createdToDispatchedMinutes = [];
    const crossDistrictDispatchToAccept = [];
    const sameDistrictDispatchToAccept = [];

    for (const r of successfulRecords) {
      if (
        r.response_status === "accepted" &&
        r.dispatched_at &&
        r.responded_at
      ) {
        const mins = msBetween(r.dispatched_at, r.responded_at) / 60000;
        dispatchToAcceptMinutes.push(mins);
        if (r.is_cross_district) {
          crossDistrictDispatchToAccept.push(mins);
        } else {
          sameDistrictDispatchToAccept.push(mins);
        }
      }
      const firstDispatch = orderIdToFirstDispatch[r.order_id];
      if (
        firstDispatch &&
        firstDispatch.order_created_at &&
        firstDispatch.dispatched_at
      ) {
        createdToDispatchedMinutes.push(
          msBetween(
            firstDispatch.order_created_at,
            firstDispatch.dispatched_at,
          ) / 60000,
        );
      }
    }

    const avgDispatchToAcceptMinutes = Number(
      average(dispatchToAcceptMinutes).toFixed(2),
    );
    const avgCreatedToDispatchedMinutes = Number(
      average(createdToDispatchedMinutes).toFixed(2),
    );

    const attempts = dispatchStats.total_dispatch_attempts || 0;
    const acceptCount = dispatchStats.total_accepted_dispatches || 0;
    const singleAttemptAcceptanceRate =
      attempts > 0 ? (acceptCount / attempts) * 100 : 0;

    const totalDispatchedOrders = dispatchStats.total_dispatched_orders || 0;
    const finalSuccessCount = successfulRecords.length;
    const finalSuccessRate =
      totalDispatchedOrders > 0
        ? (finalSuccessCount / totalDispatchedOrders) * 100
        : 0;

    const crossDistrictTotal = crossDistrictStats.cross_district_count || 0;
    const crossDistrictAccepted =
      crossDistrictStats.cross_district_accepted || 0;
    const crossDistrictAcceptRate =
      crossDistrictTotal > 0
        ? (crossDistrictAccepted / crossDistrictTotal) * 100
        : 0;

    const collisionBreakdown = collisionRecordRepository.groupByReason();

    const interventionTypeBreakdown =
      manualInterventionRepository.getInterventionTypeBreakdown();
    const districtInterventionStats =
      manualInterventionRepository.getDistrictInterventionStats();

    const manualDispatchRecords = db
      .prepare(
        `
      SELECT dr.*, o.created_at AS order_created_at, o.district_id, o.service_type
      FROM dispatch_records dr
      JOIN orders o ON dr.order_id = o.id
      WHERE dr.is_manual_dispatch = 1
      ORDER BY dr.dispatched_at
    `,
      )
      .all();

    const autoDispatchRecords = db
      .prepare(
        `
      SELECT dr.*, o.created_at AS order_created_at, o.district_id, o.service_type
      FROM dispatch_records dr
      JOIN orders o ON dr.order_id = o.id
      WHERE dr.is_manual_dispatch = 0
      ORDER BY dr.dispatched_at
    `,
      )
      .all();

    function calcDispatchMetrics(records) {
      const total = records.length;
      const accepted = records.filter(
        (r) => r.response_status === "accepted",
      ).length;
      const rejected = records.filter(
        (r) => r.response_status === "rejected",
      ).length;
      const timeout = records.filter((r) => r.is_timeout).length;
      const acceptanceRate = total > 0 ? (accepted / total) * 100 : 0;

      const avgResponseMinutes = (() => {
        const acceptedOnes = records.filter(
          (r) =>
            r.response_status === "accepted" &&
            r.dispatched_at &&
            r.responded_at,
        );
        if (!acceptedOnes.length) return 0;
        const totalMs = acceptedOnes.reduce(
          (s, r) => s + msBetween(r.dispatched_at, r.responded_at),
          0,
        );
        return totalMs / acceptedOnes.length / 60000;
      })();

      return {
        total_dispatches: total,
        accepted,
        rejected,
        timeout,
        acceptance_rate: Number(acceptanceRate.toFixed(2)),
        avg_response_minutes: Number(avgResponseMinutes.toFixed(2)),
      };
    }

    const manualMetrics = calcDispatchMetrics(manualDispatchRecords);
    const autoMetrics = calcDispatchMetrics(autoDispatchRecords);

    const intervenedOrders = db
      .prepare(
        `
      SELECT o.*, d.name AS district_name
      FROM orders o
      LEFT JOIN districts d ON o.district_id = d.id
      WHERE o.has_manual_intervention = 1
      ORDER BY o.created_at DESC
    `,
      )
      .all();

    const intervenedCompleted = intervenedOrders.filter(
      (o) => o.status === "completed",
    );
    const allCompleted = allOrders.filter((o) => o.status === "completed");

    const avgCompletionMinutes = (orders) => {
      const withDuration = orders.filter((o) => o.actual_duration_minutes);
      if (!withDuration.length) return 0;
      const total = withDuration.reduce(
        (s, o) => s + o.actual_duration_minutes,
        0,
      );
      return total / withDuration.length;
    };

    return {
      summary: {
        total_orders: totalOrders,
        total_completed: totalCompleted,
        total_cancelled: totalCancelled,
        completion_rate: Number(completionRate.toFixed(2)),
      },
      status_breakdown: statusBreakdown,
      dispatch_metrics: {
        total_dispatch_attempts: attempts,
        total_accepted_attempts: acceptCount,
        total_dispatched_orders: totalDispatchedOrders,
        total_final_success_orders: finalSuccessCount,
        single_attempt_acceptance_rate: Number(
          singleAttemptAcceptanceRate.toFixed(2),
        ),
        final_success_rate: Number(finalSuccessRate.toFixed(2)),
        avg_dispatch_to_accept_minutes: avgDispatchToAcceptMinutes,
        avg_created_to_dispatched_minutes: avgCreatedToDispatchedMinutes,
        avg_same_district_dispatch_to_accept_minutes: Number(
          average(sameDistrictDispatchToAccept).toFixed(2),
        ),
        avg_cross_district_dispatch_to_accept_minutes: Number(
          average(crossDistrictDispatchToAccept).toFixed(2),
        ),
      },
      cross_district_metrics: {
        total_cross_district_dispatches: crossDistrictTotal,
        cross_district_accepted: crossDistrictAccepted,
        cross_district_acceptance_rate: Number(
          crossDistrictAcceptRate.toFixed(2),
        ),
      },
      collision_metrics: {
        total_collision_prevented: collisionCount,
        breakdown: collisionBreakdown,
      },
      manual_intervention_metrics: {
        total_interventions: interventionTypeBreakdown.reduce(
          (s, t) => s + t.count,
          0,
        ),
        intervened_orders: intervenedOrders.length,
        intervention_rate:
          totalOrders > 0
            ? Number(((intervenedOrders.length / totalOrders) * 100).toFixed(2))
            : 0,
        by_type: interventionTypeBreakdown,
        manual_vs_auto: {
          manual: manualMetrics,
          auto: autoMetrics,
        },
        completion_comparison: {
          intervened_completed: intervenedCompleted.length,
          intervened_completion_rate:
            intervenedOrders.length > 0
              ? Number(
                  (
                    (intervenedCompleted.length / intervenedOrders.length) *
                    100
                  ).toFixed(2),
                )
              : 0,
          all_completed: allCompleted.length,
          all_completion_rate: Number(completionRate.toFixed(2)),
          avg_completion_minutes_intervened: Number(
            avgCompletionMinutes(intervenedCompleted).toFixed(2),
          ),
          avg_completion_minutes_all: Number(
            avgCompletionMinutes(allCompleted).toFixed(2),
          ),
        },
        district_ranking: districtInterventionStats.map((d) => ({
          district_id: d.district_id,
          district_name: d.district_name,
          intervention_count: d.intervention_count,
          intervened_orders: d.intervened_orders,
          manual_assign_count: d.manual_assign_count,
          skip_count: d.skip_count,
          manual_redispatch_count: d.manual_redispatch_count,
        })),
      },
      district_stats: districtCounts.map((d) => ({
        district_id: d.district_id,
        district_name: d.district_name,
        total_orders: d.order_count,
        completed_orders: d.completed_count,
        completion_rate:
          d.order_count > 0
            ? Number(((d.completed_count / d.order_count) * 100).toFixed(2))
            : 0,
      })),
    };
  },

  getDistrictStatistics() {
    const districts = districtRepository.findAll();
    const districtInterventionStats =
      manualInterventionRepository.getDistrictInterventionStats();
    const interventionMap = {};
    districtInterventionStats.forEach((d) => {
      interventionMap[d.district_id] = d;
    });

    return districts.map((district) => {
      const orders = orderRepository.findAll({ districtId: district.id });
      const dispatchRecords = db
        .prepare(
          `
        SELECT dr.*, o.created_at AS order_created_at FROM dispatch_records dr
        JOIN orders o ON dr.order_id = o.id
        WHERE o.district_id = ?
      `,
        )
        .all(district.id);

      const statusBreakdown = {};
      for (const o of orders) {
        statusBreakdown[o.status] = (statusBreakdown[o.status] || 0) + 1;
      }

      const successfulRecords = dispatchRecords.filter(
        (r) => r.is_success === 1,
      );
      const orderIdToFirstDispatch = {};
      for (const r of dispatchRecords) {
        if (
          !orderIdToFirstDispatch[r.order_id] ||
          new Date(r.dispatched_at) <
            new Date(orderIdToFirstDispatch[r.order_id].dispatched_at)
        ) {
          orderIdToFirstDispatch[r.order_id] = r;
        }
      }

      const dispatchedCount = dispatchRecords.length;
      const acceptedCount = dispatchRecords.filter(
        (r) => r.response_status === "accepted",
      ).length;
      const singleAttemptAcceptanceRate =
        dispatchedCount > 0 ? (acceptedCount / dispatchedCount) * 100 : 0;

      const districtDispatchedOrders = new Set(
        dispatchRecords.map((r) => r.order_id),
      ).size;
      const finalSuccessCount = successfulRecords.length;
      const finalSuccessRate =
        districtDispatchedOrders > 0
          ? (finalSuccessCount / districtDispatchedOrders) * 100
          : 0;

      const avgDispatchToAccept = average(
        successfulRecords
          .filter(
            (r) =>
              r.response_status === "accepted" &&
              r.dispatched_at &&
              r.responded_at,
          )
          .map((r) => msBetween(r.dispatched_at, r.responded_at) / 60000),
      );

      const avgCreatedToDispatched = average(
        successfulRecords
          .map((r) => orderIdToFirstDispatch[r.order_id])
          .filter((r) => r && r.order_created_at && r.dispatched_at)
          .map((r) => msBetween(r.order_created_at, r.dispatched_at) / 60000),
      );

      const crossDistrictCount = dispatchRecords.filter(
        (r) => r.is_cross_district,
      ).length;

      const collisionCount = collisionRecordRepository.findAll().filter((c) => {
        const order = orderRepository.findById(c.order_id);
        return order && order.district_id === district.id;
      }).length;

      const intervenedOrders = orders.filter((o) => o.has_manual_intervention);
      const interventionData = interventionMap[district.id] || {};

      const manualDispatchCount = dispatchRecords.filter(
        (r) => r.is_manual_dispatch,
      ).length;
      const manualAcceptedCount = dispatchRecords.filter(
        (r) => r.is_manual_dispatch && r.response_status === "accepted",
      ).length;
      const manualAcceptanceRate =
        manualDispatchCount > 0
          ? (manualAcceptedCount / manualDispatchCount) * 100
          : 0;

      const completedOrders = orders.filter((o) => o.status === "completed");
      const intervenedCompleted = intervenedOrders.filter(
        (o) => o.status === "completed",
      );
      const avgCompletionMinutes = (list) => {
        const withDuration = list.filter((o) => o.actual_duration_minutes);
        if (!withDuration.length) return 0;
        const total = withDuration.reduce(
          (s, o) => s + o.actual_duration_minutes,
          0,
        );
        return total / withDuration.length;
      };

      return {
        district_id: district.id,
        district_name: district.name,
        order_count: orders.length,
        status_breakdown: statusBreakdown,
        dispatch_metrics: {
          dispatch_attempts: dispatchedCount,
          accepted_attempts: acceptedCount,
          single_attempt_acceptance_rate: Number(
            singleAttemptAcceptanceRate.toFixed(2),
          ),
          final_success_rate: Number(finalSuccessRate.toFixed(2)),
          total_dispatched_orders: districtDispatchedOrders,
          total_final_success_orders: finalSuccessCount,
          avg_dispatch_to_accept_minutes: Number(
            avgDispatchToAccept.toFixed(2),
          ),
          avg_created_to_dispatched_minutes: Number(
            avgCreatedToDispatched.toFixed(2),
          ),
          cross_district_dispatches: crossDistrictCount,
        },
        collision_prevented: collisionCount,
        manual_intervention: {
          total_interventions: interventionData.intervention_count || 0,
          intervened_orders: intervenedOrders.length,
          intervention_rate:
            orders.length > 0
              ? Number(
                  ((intervenedOrders.length / orders.length) * 100).toFixed(2),
                )
              : 0,
          manual_assign_count: interventionData.manual_assign_count || 0,
          skip_count: interventionData.skip_count || 0,
          manual_redispatch_count:
            interventionData.manual_redispatch_count || 0,
          manual_dispatch_attempts: manualDispatchCount,
          manual_accepted_attempts: manualAcceptedCount,
          manual_acceptance_rate: Number(manualAcceptanceRate.toFixed(2)),
          completion_comparison: {
            intervened_completed: intervenedCompleted.length,
            intervened_completion_rate:
              intervenedOrders.length > 0
                ? Number(
                    (
                      (intervenedCompleted.length / intervenedOrders.length) *
                      100
                    ).toFixed(2),
                  )
                : 0,
            all_completed: completedOrders.length,
            all_completion_rate:
              orders.length > 0
                ? Number(
                    ((completedOrders.length / orders.length) * 100).toFixed(2),
                  )
                : 0,
            avg_completion_minutes_intervened: Number(
              avgCompletionMinutes(intervenedCompleted).toFixed(2),
            ),
            avg_completion_minutes_all: Number(
              avgCompletionMinutes(completedOrders).toFixed(2),
            ),
          },
        },
      };
    });
  },

  getWorkerStatistics() {
    const workers = db
      .prepare(
        `
      SELECT w.*, d.name AS district_name
      FROM workers w
      LEFT JOIN districts d ON w.district_id = d.id
      ORDER BY d.name, w.name
    `,
      )
      .all();

    return workers.map((w) => {
      const records = dispatchRecordRepository.findByWorkerId(w.id);
      const dispatched = records.length;
      const accepted = records.filter(
        (r) => r.response_status === "accepted",
      ).length;
      const rejected = records.filter(
        (r) => r.response_status === "rejected",
      ).length;
      const timeout = records.filter((r) => r.is_timeout).length;
      const crossDistrictDispatches = records.filter(
        (r) => r.is_cross_district,
      ).length;
      const singleAttemptAcceptanceRate =
        dispatched > 0 ? (accepted / dispatched) * 100 : 0;

      const successfulRecords = records.filter((r) => r.is_success === 1);
      const finalSuccessCount = successfulRecords.length;

      const manualDispatches = records.filter(
        (r) => r.is_manual_dispatch,
      ).length;
      const manualAccepted = records.filter(
        (r) => r.is_manual_dispatch && r.response_status === "accepted",
      ).length;
      const manualAcceptanceRate =
        manualDispatches > 0 ? (manualAccepted / manualDispatches) * 100 : 0;

      const skippedRecords = manualInterventionRepository.findAll({
        workerId: w.id,
        interventionType: "skip_worker",
      });
      const timesSkipped = skippedRecords.length;

      const assignedByManual = manualInterventionRepository
        .findAll({
          workerId: w.id,
          interventionType: "manual_assign",
        })
        .filter((mi) => mi.after_worker_id === w.id).length;

      const activeOrders = orderRepository.findActiveOrdersByWorker(w.id);
      const completedOrders = orderRepository.findAll({
        workerId: w.id,
        status: "completed",
      });

      const totalActualMinutes = completedOrders.reduce(
        (s, o) => s + (o.actual_duration_minutes || 0),
        0,
      );

      const acceptedDispatchToAcceptMinutes = successfulRecords
        .filter(
          (r) =>
            r.response_status === "accepted" &&
            r.dispatched_at &&
            r.responded_at,
        )
        .map((r) => msBetween(r.dispatched_at, r.responded_at) / 60000);

      return {
        worker_id: w.id,
        worker_name: w.name,
        district_name: w.district_name,
        skills: JSON.parse(w.skills || "[]"),
        max_concurrent: w.max_concurrent,
        status: w.status,
        performance: {
          total_dispatched: dispatched,
          total_accepted: accepted,
          total_rejected: rejected,
          total_timeout: timeout,
          single_attempt_acceptance_rate: Number(
            singleAttemptAcceptanceRate.toFixed(2),
          ),
          final_success_count: finalSuccessCount,
          cross_district_dispatches: crossDistrictDispatches,
          avg_response_minutes: Number(
            average(acceptedDispatchToAcceptMinutes).toFixed(2),
          ),
          active_orders: activeOrders.length,
          completed_orders: completedOrders.length,
          total_service_minutes: totalActualMinutes,
        },
        manual_intervention_stats: {
          times_assigned_manually: assignedByManual,
          times_skipped: timesSkipped,
          manual_dispatches: manualDispatches,
          manual_accepted: manualAccepted,
          manual_acceptance_rate: Number(manualAcceptanceRate.toFixed(2)),
        },
      };
    });
  },
};

module.exports = statisticsService;
