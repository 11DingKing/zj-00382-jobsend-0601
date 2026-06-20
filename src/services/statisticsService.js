const orderRepository = require("../repositories/orderRepository");
const districtRepository =
  require("../repositories/districtRepository").districtRepository;
const dispatchRecordRepository = require("../repositories/dispatchRecordRepository");
const collisionRecordRepository = require("../repositories/collisionRecordRepository");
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

    const dispatchToAcceptMinutes = [];
    const createdToDispatchedMinutes = [];
    const crossDistrictDispatchToAccept = [];
    const sameDistrictDispatchToAccept = [];

    for (const r of allDispatchRecords) {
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
      if (r.order_created_at && r.dispatched_at) {
        createdToDispatchedMinutes.push(
          msBetween(r.order_created_at, r.dispatched_at) / 60000,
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
    const overallAcceptanceRate =
      attempts > 0 ? (acceptCount / attempts) * 100 : 0;

    const crossDistrictTotal = crossDistrictStats.cross_district_count || 0;
    const crossDistrictAccepted =
      crossDistrictStats.cross_district_accepted || 0;
    const crossDistrictAcceptRate =
      crossDistrictTotal > 0
        ? (crossDistrictAccepted / crossDistrictTotal) * 100
        : 0;

    const collisionBreakdown = collisionRecordRepository.groupByReason();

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
        total_dispatched_orders: dispatchStats.total_dispatched_orders || 0,
        overall_acceptance_rate: Number(overallAcceptanceRate.toFixed(2)),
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

      const dispatchedCount = dispatchRecords.length;
      const acceptedCount = dispatchRecords.filter(
        (r) => r.response_status === "accepted",
      ).length;
      const acceptanceRate =
        dispatchedCount > 0 ? (acceptedCount / dispatchedCount) * 100 : 0;

      const avgDispatchToAccept = average(
        dispatchRecords
          .filter(
            (r) =>
              r.response_status === "accepted" &&
              r.dispatched_at &&
              r.responded_at,
          )
          .map((r) => msBetween(r.dispatched_at, r.responded_at) / 60000),
      );

      const avgCreatedToDispatched = average(
        dispatchRecords
          .filter((r) => r.order_created_at && r.dispatched_at)
          .map((r) => msBetween(r.order_created_at, r.dispatched_at) / 60000),
      );

      const crossDistrictCount = dispatchRecords.filter(
        (r) => r.is_cross_district,
      ).length;

      const collisionCount = collisionRecordRepository.findAll().filter((c) => {
        const order = orderRepository.findById(c.order_id);
        return order && order.district_id === district.id;
      }).length;

      return {
        district_id: district.id,
        district_name: district.name,
        order_count: orders.length,
        status_breakdown: statusBreakdown,
        dispatch_metrics: {
          dispatch_attempts: dispatchedCount,
          accepted_attempts: acceptedCount,
          acceptance_rate: Number(acceptanceRate.toFixed(2)),
          avg_dispatch_to_accept_minutes: Number(
            avgDispatchToAccept.toFixed(2),
          ),
          avg_created_to_dispatched_minutes: Number(
            avgCreatedToDispatched.toFixed(2),
          ),
          cross_district_dispatches: crossDistrictCount,
        },
        collision_prevented: collisionCount,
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
      const acceptanceRate = dispatched > 0 ? (accepted / dispatched) * 100 : 0;

      const activeOrders = orderRepository.findActiveOrdersByWorker(w.id);
      const completedOrders = orderRepository.findAll({
        workerId: w.id,
        status: "completed",
      });

      const totalActualMinutes = completedOrders.reduce(
        (s, o) => s + (o.actual_duration_minutes || 0),
        0,
      );

      const acceptedDispatchToAcceptMinutes = records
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
          acceptance_rate: Number(acceptanceRate.toFixed(2)),
          cross_district_dispatches: crossDistrictDispatches,
          avg_response_minutes: Number(
            average(acceptedDispatchToAcceptMinutes).toFixed(2),
          ),
          active_orders: activeOrders.length,
          completed_orders: completedOrders.length,
          total_service_minutes: totalActualMinutes,
        },
      };
    });
  },
};

module.exports = statisticsService;
