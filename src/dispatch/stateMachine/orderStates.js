const OrderStatus = Object.freeze({
  PENDING_DISPATCH: "pending_dispatch",
  DISPATCHED: "dispatched",
  REDISPATCHED: "redispatched",
  ACCEPTED: "accepted",
  IN_SERVICE: "in_service",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
});

const DispatchResponseStatus = Object.freeze({
  ACCEPTED: "accepted",
  REJECTED: "rejected",
  TIMEOUT: "timeout",
});

const TerminalOrderStatuses = Object.freeze([
  OrderStatus.COMPLETED,
  OrderStatus.CANCELLED,
  OrderStatus.IN_SERVICE,
]);

const StatusFlow = Object.freeze({
  [OrderStatus.PENDING_DISPATCH]: [
    OrderStatus.DISPATCHED,
    OrderStatus.CANCELLED,
  ],
  [OrderStatus.DISPATCHED]: [
    OrderStatus.ACCEPTED,
    OrderStatus.REDISPATCHED,
    OrderStatus.CANCELLED,
  ],
  [OrderStatus.REDISPATCHED]: [OrderStatus.DISPATCHED, OrderStatus.CANCELLED],
  [OrderStatus.ACCEPTED]: [OrderStatus.IN_SERVICE, OrderStatus.CANCELLED],
  [OrderStatus.IN_SERVICE]: [OrderStatus.COMPLETED],
  [OrderStatus.COMPLETED]: [],
  [OrderStatus.CANCELLED]: [],
});

function isStatusAllowed(currentStatus, nextStatus) {
  const allowed = StatusFlow[currentStatus] || [];
  return allowed.includes(nextStatus);
}

function isTerminalStatus(status) {
  return TerminalOrderStatuses.includes(status);
}

function canDispatch(status) {
  return (
    status === OrderStatus.PENDING_DISPATCH ||
    status === OrderStatus.REDISPATCHED
  );
}

function canAccept(status) {
  return (
    status === OrderStatus.DISPATCHED || status === OrderStatus.REDISPATCHED
  );
}

function canReject(status) {
  return (
    status === OrderStatus.DISPATCHED || status === OrderStatus.REDISPATCHED
  );
}

function canStartService(status) {
  return status === OrderStatus.ACCEPTED;
}

function canCompleteService(status) {
  return status === OrderStatus.IN_SERVICE;
}

function canCancel(status) {
  return (
    status !== OrderStatus.COMPLETED &&
    status !== OrderStatus.CANCELLED &&
    status !== OrderStatus.IN_SERVICE
  );
}

function canRedispatch(status) {
  return !isTerminalStatus(status);
}

module.exports = {
  OrderStatus,
  DispatchResponseStatus,
  TerminalOrderStatuses,
  StatusFlow,
  isStatusAllowed,
  isTerminalStatus,
  canDispatch,
  canAccept,
  canReject,
  canStartService,
  canCompleteService,
  canCancel,
  canRedispatch,
};
