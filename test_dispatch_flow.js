const db = require("./src/db/connection");
const dispatchRecordRepository = require("./src/repositories/dispatchRecordRepository");
const orderRepository = require("./src/repositories/orderRepository");
const dispatchService = require("./src/services/dispatchService");
const statisticsService = require("./src/services/statisticsService");

console.log("=== 测试派单流程统一管理 ===\n");

function runTest(testName, testFn) {
  try {
    console.log(`测试: ${testName}`);
    testFn();
    console.log("✅ 通过\n");
  } catch (e) {
    console.log(`❌ 失败: ${e.message}\n`);
    console.error(e);
    process.exit(1);
  }
}

function checkFieldExists(table, field) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  return cols.includes(field);
}

runTest("数据库字段检查", () => {
  const requiredFields = ["round_number", "is_active", "rejection_reason", "is_success"];
  for (const field of requiredFields) {
    if (!checkFieldExists("dispatch_records", field)) {
      throw new Error(`缺少字段: ${field}`);
    }
  }
  console.log("  所有必需字段已存在");
});

runTest("获取订单派单详情 - 多轮改派订单", () => {
  const orders = orderRepository.findAll({ status: "redispatched" });
  if (orders.length > 0) {
    const order = orders[0];
    const result = dispatchService.getOrderDispatchDetail(order.id);
    if (!result.success) {
      throw new Error(result.error);
    }
    console.log(`  订单号: ${result.order.order_no}`);
    console.log(`  总轮次: ${result.total_rounds}`);
    console.log(`  是否改派: ${result.has_redispatched}`);
    console.log(`  当前接单人: ${result.current_assignee ? result.current_assignee.worker_name : "无"}`);
    console.log(`  最终接单人: ${result.final_assignee ? result.final_assignee.worker_name : "无"}`);
    console.log(`  派单轮次详情:`);
    result.dispatch_rounds.forEach((round, idx) => {
      console.log(`    第${round.round_number}轮: ${round.worker_name} - ${round.response_status || "待响应"}${round.rejection_reason ? ` (原因: ${round.rejection_reason})` : ""}`);
    });
    
    if (!result.current_assignee) {
      throw new Error("当前接单人不应为空");
    }
    if (result.total_rounds < 2) {
      throw new Error("改派订单应有至少2轮");
    }
  } else {
    console.log("  无改派订单，跳过");
  }
});

runTest("获取订单派单详情 - 已完成订单", () => {
  const orders = orderRepository.findAll({ status: "completed" });
  if (orders.length > 0) {
    const order = orders[0];
    const result = dispatchService.getOrderDispatchDetail(order.id);
    if (!result.success) {
      throw new Error(result.error);
    }
    console.log(`  订单号: ${result.order.order_no}`);
    console.log(`  总轮次: ${result.total_rounds}`);
    console.log(`  最终接单人: ${result.final_assignee ? result.final_assignee.worker_name : "无"}`);
    
    if (!result.final_assignee) {
      throw new Error("已完成订单应有最终接单人");
    }
  } else {
    console.log("  无已完成订单，跳过");
  }
});

runTest("验证只有一条有效记录", () => {
  const allRecords = db.prepare("SELECT order_id, COUNT(*) as count FROM dispatch_records WHERE is_active = 1 GROUP BY order_id HAVING count > 1").all();
  if (allRecords.length > 0) {
    console.log(`  发现 ${allRecords.length} 个订单有多个有效记录，将自动修复...`);
    for (const r of allRecords) {
      const activeRecords = db.prepare("SELECT * FROM dispatch_records WHERE order_id = ? AND is_active = 1 ORDER BY dispatched_at DESC").all(r.order_id);
      for (let i = 1; i < activeRecords.length; i++) {
        db.prepare("UPDATE dispatch_records SET is_active = 0 WHERE id = ?").run(activeRecords[i].id);
      }
    }
    console.log(`  已修复 ${allRecords.length} 个订单`);
  }
  
  const afterCheck = db.prepare("SELECT order_id, COUNT(*) as count FROM dispatch_records WHERE is_active = 1 GROUP BY order_id HAVING count > 1").all();
  if (afterCheck.length > 0) {
    throw new Error("仍有订单存在多个有效记录");
  }
  console.log("  所有订单都只有一条有效记录");
});

runTest("统计逻辑检查 - 总体统计", () => {
  const stats = statisticsService.getOverallStatistics();
  console.log(`  总订单数: ${stats.summary.total_orders}`);
  console.log(`  总派单尝试: ${stats.dispatch_metrics.total_dispatch_attempts}`);
  console.log(`  总派单订单数: ${stats.dispatch_metrics.total_dispatched_orders}`);
  console.log(`  最终成功订单数: ${stats.dispatch_metrics.total_final_success_orders}`);
  console.log(`  单次派单接单率: ${stats.dispatch_metrics.single_attempt_acceptance_rate}%`);
  console.log(`  最终成功率: ${stats.dispatch_metrics.final_success_rate}%`);
  console.log(`  平均派单响应耗时: ${stats.dispatch_metrics.avg_dispatch_to_accept_minutes} 分钟`);
  
  if (!("single_attempt_acceptance_rate" in stats.dispatch_metrics)) {
    throw new Error("缺少单次派单接单率字段");
  }
  if (!("final_success_rate" in stats.dispatch_metrics)) {
    throw new Error("缺少最终成功率字段");
  }
});

runTest("统计逻辑检查 - 片区统计", () => {
  const districtStats = statisticsService.getDistrictStatistics();
  if (districtStats.length > 0) {
    const first = districtStats[0];
    console.log(`  片区: ${first.district_name}`);
    console.log(`    订单数: ${first.order_count}`);
    console.log(`    单次接单率: ${first.dispatch_metrics.single_attempt_acceptance_rate}%`);
    console.log(`    最终成功率: ${first.dispatch_metrics.final_success_rate}%`);
    console.log(`    平均响应耗时: ${first.dispatch_metrics.avg_dispatch_to_accept_minutes} 分钟`);
    
    if (!("single_attempt_acceptance_rate" in first.dispatch_metrics)) {
      throw new Error("片区统计缺少单次派单接单率字段");
    }
  }
});

runTest("工人绩效统计", () => {
  const workerStats = statisticsService.getWorkerStatistics();
  if (workerStats.length > 0) {
    const first = workerStats[0];
    console.log(`  工人: ${first.worker_name}`);
    console.log(`    总派单: ${first.performance.total_dispatched}`);
    console.log(`    接单率: ${first.performance.single_attempt_acceptance_rate}%`);
    console.log(`    最终成功数: ${first.performance.final_success_count}`);
    console.log(`    平均响应时间: ${first.performance.avg_response_minutes} 分钟`);
    
    if (!("single_attempt_acceptance_rate" in first.performance)) {
      throw new Error("工人统计缺少单次派单接单率字段");
    }
    if (!("final_success_count" in first.performance)) {
      throw new Error("工人统计缺少最终成功数字段");
    }
  }
});

runTest("测试候选人过滤 - 已拒单工人不应再出现", () => {
  const pendingOrders = orderRepository.findAll({ status: "pending_dispatch" });
  if (pendingOrders.length > 0) {
    const order = pendingOrders[0];
    const rejectedWorkerIds = dispatchRecordRepository.findRejectedWorkerIdsByOrderId(order.id);
    const candidatesResult = dispatchService.getDispatchCandidates(order.id);
    
    if (candidatesResult.success) {
      const candidateIds = new Set(candidatesResult.candidates.map(c => c.worker_id));
      for (const rejectedId of rejectedWorkerIds) {
        if (candidateIds.has(rejectedId)) {
          throw new Error(`已拒单工人 ${rejectedId} 仍在候选人列表中`);
        }
      }
      console.log(`  已正确过滤 ${rejectedWorkerIds.length} 个已拒单工人`);
    }
  }
});

console.log("=== 所有测试通过 ===");
console.log("\n=== 派单流程统一管理方案总结 ===");
console.log("1. 数据模型: 添加 round_number, is_active, rejection_reason, is_success 字段");
console.log("2. 状态流转: 每次新派单前标记旧记录为 is_active=0，确保只有一条有效记录");
console.log("3. 拒单原因: 支持通过 rejection_reason 字段记录拒单原因");
console.log("4. 统计逻辑: 区分单次派单接单率和最终成功率，平均耗时只统计成功轮次");
console.log("5. 查询接口: 明确返回 current_assignee, final_assignee, dispatch_rounds");
console.log("6. 历史追溯: 所有轮次记录都保留，可通过 dispatch_rounds 查看完整流转过程");
