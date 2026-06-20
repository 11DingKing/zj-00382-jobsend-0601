const orderRepository = require("../repositories/orderRepository");
const { districtRepository } = require("../repositories/districtRepository");
const workerRepository = require("../repositories/workerRepository");

function generateOrderNo() {
  const now = new Date();
  const dateStr =
    now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, "0") +
    String(now.getDate()).padStart(2, "0");
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `ORD${dateStr}${rand}`;
}

function validateOrderPayload(data) {
  const errors = [];
  if (!data.customer_name) errors.push("customer_name required");
  if (!data.customer_phone) errors.push("customer_phone required");
  if (!data.district_id && !data.district_name)
    errors.push("district_id or district_name required");
  if (!data.service_type) errors.push("service_type required");
  if (!data.address) errors.push("address required");
  if (!data.expected_start_time) errors.push("expected_start_time required");
  if (!data.service_duration_minutes || data.service_duration_minutes <= 0) {
    errors.push("service_duration_minutes positive required");
  }
  return errors;
}

function calcMinutesBetween(isoStart, isoEnd) {
  return Math.round((new Date(isoEnd) - new Date(isoStart)) / (1000 * 60));
}

const orderService = {
  async createOrder(data) {
    const errors = validateOrderPayload(data);
    if (errors.length) {
      return { success: false, errors };
    }

    let districtId = data.district_id;
    if (!districtId && data.district_name) {
      const district = districtRepository.findByName(data.district_name);
      if (!district) {
        return { success: false, errors: ["district_not_found"] };
      }
      districtId = district.id;
    } else if (districtId) {
      const district = districtRepository.findById(districtId);
      if (!district) {
        return { success: false, errors: ["district_not_found"] };
      }
    }

    const order = orderRepository.create({
      order_no: data.order_no || generateOrderNo(),
      customer_name: data.customer_name,
      customer_phone: data.customer_phone,
      district_id: districtId,
      service_type: data.service_type,
      address: data.address,
      expected_start_time: data.expected_start_time,
      service_duration_minutes: data.service_duration_minutes,
      status: "pending_dispatch",
    });

    return { success: true, order };
  },

  listOrders(filters = {}) {
    const orders = orderRepository.findAll(filters);
    return { success: true, orders, total: orders.length };
  },

  getOrderDetail(orderId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    return { success: true, order };
  },

  startService(orderId, workerId) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (order.status !== "accepted") {
      return { success: false, error: "ORDER_NOT_ACCEPTED" };
    }
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    const now = new Date().toISOString();
    const updated = orderRepository.update(orderId, {
      status: "in_service",
      service_started_at: now,
    });
    return { success: true, order: updated, started_at: now };
  },

  completeService(orderId, workerId, actualDuration) {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (order.status !== "in_service") {
      return { success: false, error: "ORDER_NOT_IN_SERVICE" };
    }
    if (order.assigned_worker_id !== workerId) {
      return { success: false, error: "WORKER_NOT_ASSIGNED" };
    }
    const now = new Date().toISOString();
    const start = order.service_started_at || now;
    const actual =
      actualDuration > 0 ? actualDuration : calcMinutesBetween(start, now);
    const updated = orderRepository.update(orderId, {
      status: "completed",
      service_ended_at: now,
      actual_duration_minutes: actual,
      completed_at: now,
    });
    return {
      success: true,
      order: updated,
      ended_at: now,
      actual_duration_minutes: actual,
    };
  },

  cancelOrder(orderId, reason = "customer_cancelled") {
    const order = orderRepository.findById(orderId);
    if (!order) {
      return { success: false, error: "ORDER_NOT_FOUND" };
    }
    if (["completed", "cancelled", "in_service"].includes(order.status)) {
      return { success: false, error: "ORDER_CANNOT_BE_CANCELLED" };
    }
    const now = new Date().toISOString();
    const updated = orderRepository.update(orderId, {
      status: "cancelled",
      cancelled_at: now,
    });
    return { success: true, order: updated, cancelled_at: now, reason };
  },

  getWorkerActiveOrders(workerId) {
    const worker = workerRepository.findById(workerId);
    if (!worker) {
      return { success: false, error: "WORKER_NOT_FOUND" };
    }
    const orders = orderRepository.findActiveOrdersByWorker(workerId);
    return { success: true, worker, orders, total: orders.length };
  },
};

module.exports = orderService;
