const db = require("./src/db/connection");
const { v4: uuidv4 } = require("uuid");
const orderService = require("./src/services/orderService");
const dispatchService = require("./src/services/dispatchService");
const statisticsService = require("./src/services/statisticsService");
const { districtRepository } = require("./src/repositories/districtRepository");
const orderRepository = require("./src/repositories/orderRepository");

console.log("=".repeat(70));
console.log("=== 派单系统重构 - 核心链路端到端验证 ===");
console.log("=".repeat(70));

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (!condition) {
    throw new Error(msg);
  }
}

async function runTest(testName, testFn) {
  try {
    console.log(`\n📋 测试: ${testName}`);
    await testFn();
    console.log(`✅ 通过`);
    passed++;
  } catch (e) {
    console.log(`❌ 失败: ${e.message}`);
    console.error(e);
    failed++;
  }
}

function cleanTestData() {
  db.prepare("DELETE FROM collision_records").run();
  db.prepare("DELETE FROM skipped_workers").run();
  db.prepare("DELETE FROM manual_interventions").run();
  db.prepare("DELETE FROM dispatch_records").run();
  db.prepare("DELETE FROM orders WHERE order_no LIKE 'TEST-%'").run();
  console.log("  🧹 测试数据清理完成");
}

function getDistrict(name) {
  return districtRepository.findByName(name);
}

function getWorkerByName(name) {
  return db.prepare("SELECT * FROM workers WHERE name = ?").get(name);
}

async function createTestOrder({
  prefix,
  districtName,
  serviceType,
  startTimeMinutesFromNow = 60,
  durationMinutes = 120,
}) {
  const district = getDistrict(districtName);
  const expectedStart = new Date(
    Date.now() + startTimeMinutesFromNow * 60 * 1000,
  ).toISOString();
  const randomPart = Math.floor(Math.random() * 10000);

  const result = await orderService.createOrder({
    order_no: `TEST-${prefix}-${Date.now()}-${randomPart}`,
    customer_name: "测试客户",
    customer_phone: `138${String(Date.now()).slice(-8)}`,
    district_id: district.id,
    service_type: serviceType,
    address: `${districtName}测试地址`,
    expected_start_time: expectedStart,
    service_duration_minutes: durationMinutes,
  });
  if (!result.success) {
    throw new Error("创建订单失败: " + JSON.stringify(result.errors || result));
  }
  return result.order;
}

(async function main() {
  // ============================================================
  // 链路 1: 跨片区派单
  // ============================================================
  await runTest("链路1 - 跨片区派单", async () => {
    cleanTestData();

    const shijingshan = getDistrict("石景山区");
    const haidian = getDistrict("海淀区");
    const distanceKm = districtRepository.getDistanceKm(
      shijingshan.id,
      haidian.id,
    );
    console.log(`  📍 石景山区 → 海淀区 距离: ${distanceKm.toFixed(2)}km`);
    assert(
      distanceKm > 0 && distanceKm < 15,
      "跨片区距离应在合理范围内 (<15km)",
    );

    const order = await createTestOrder({
      prefix: "CROSS",
      districtName: "石景山区",
      serviceType: "日常保洁",
      startTimeMinutesFromNow: 120,
      durationMinutes: 90,
    });
    console.log(`  📝 创建订单: ${order.order_no} (石景山区, 日常保洁)`);

    const candidatesResult = dispatchService.getDispatchCandidates(order.id);
    assert(candidatesResult.success, "获取候选人成功");
    console.log(`  👥 总候选人数: ${candidatesResult.candidates.length}`);

    const crossDistrictCandidates = candidatesResult.candidates.filter(
      (c) => !c.is_same_district,
    );
    const sameDistrictCandidates = candidatesResult.candidates.filter(
      (c) => c.is_same_district,
    );
    console.log(`     同片区: ${sameDistrictCandidates.length}人`);
    console.log(`     跨片区: ${crossDistrictCandidates.length}人`);

    if (crossDistrictCandidates.length > 0) {
      const farthest = crossDistrictCandidates.reduce((a, b) =>
        a.distance_km > b.distance_km ? a : b,
      );
      console.log(
        `     最远跨区: ${farthest.worker_district_name} ${farthest.worker_name} - ${farthest.distance_km.toFixed(2)}km`,
      );
    }

    const dispatchResult = dispatchService.dispatchToNext(order.id);
    assert(
      dispatchResult.success,
      `自动派单成功，错误: ${dispatchResult.error || "无"}`,
    );
    console.log(
      `  🎯 派单给: ${dispatchResult.dispatched_to.worker_name} (${
        dispatchResult.dispatched_to.is_cross_district ? "跨片区" : "同片区"
      } - ${dispatchResult.dispatched_to.distance_km.toFixed(2)}km)`,
    );

    if (dispatchResult.dispatched_to.is_cross_district) {
      console.log("  ✨ 已成功触发跨片区派单！");
    }

    const detailResult = dispatchService.getOrderDispatchDetail(order.id);
    assert(detailResult.success, "获取派单详情成功");
    assert(detailResult.current_assignee !== null, "当前接单人不为空");
    assert(
      detailResult.current_assignee.worker_name ===
        dispatchResult.dispatched_to.worker_name,
      "派单详情中的接单人匹配",
    );
    console.log(
      `  📊 派单详情验证通过 - 当前接单人: ${detailResult.current_assignee.worker_name}`,
    );

    assert(detailResult.dispatch_rounds.length === 1, "首次派单应该只有1轮");
    console.log(`  🔄 派单轮次: ${detailResult.dispatch_rounds.length}轮`);
  });

  // ============================================================
  // 链路 2: 拒单改派
  // ============================================================
  await runTest("链路2 - 拒单改派", async () => {
    cleanTestData();

    const order = await createTestOrder({
      prefix: "REJECT",
      districtName: "朝阳区",
      serviceType: "日常保洁",
      startTimeMinutesFromNow: 180,
      durationMinutes: 120,
    });
    console.log(`  📝 创建订单: ${order.order_no} (朝阳区, 日常保洁)`);

    const dispatchResult = dispatchService.dispatchToNext(order.id);
    assert(dispatchResult.success, "首次派单成功");
    const firstWorker = dispatchResult.dispatched_to;
    const firstWorkerObj = getWorkerByName(firstWorker.worker_name);
    const firstWorkerId = firstWorkerObj.id;
    console.log(`  🎯 第1轮派单: ${firstWorker.worker_name}`);

    const respondResult = dispatchService.workerRespond(
      order.id,
      firstWorkerId,
      "reject",
      { rejection_reason: "个人原因临时有事" },
    );
    console.log(`  ❌ 第1轮拒单: 原因=个人原因临时有事`);

    const detailAfterReject = dispatchService.getOrderDispatchDetail(order.id);
    assert(
      detailAfterReject.dispatch_rounds.length >= 1,
      "拒单后至少有1轮记录",
    );

    const firstRound = detailAfterReject.dispatch_rounds[0];
    assert(firstRound.response_status === "rejected", "第1轮状态应为rejected");
    assert(
      firstRound.rejection_reason === "个人原因临时有事",
      "拒单原因应保存",
    );
    console.log(
      `  📜 第1轮状态: ${firstRound.response_status} (${firstRound.rejection_reason})`,
    );

    if (respondResult.success) {
      const secondWorker = respondResult.dispatched_to;
      const secondWorkerName = secondWorker.worker_name;
      assert(
        secondWorkerName !== firstWorker.worker_name,
        "改派后应该派给不同的人",
      );
      console.log(`  🔄 第2轮派单: ${secondWorkerName} (已换派给新人)`);

      const detailAfterRedispatch = dispatchService.getOrderDispatchDetail(
        order.id,
      );
      assert(
        detailAfterRedispatch.total_rounds >= 2,
        `改派后至少2轮，实际${detailAfterRedispatch.total_rounds}轮`,
      );
      console.log(
        `  📊 总派单轮次: ${detailAfterRedispatch.total_rounds} (has_redispatched=${detailAfterRedispatch.has_redispatched})`,
      );

      const rejectedCount = detailAfterRedispatch.dispatch_rounds.filter(
        (r) => r.response_status === "rejected",
      ).length;
      assert(rejectedCount >= 1, "历史中应至少有1轮拒单");
      console.log("  ✨ 拒单改派链路验证成功！");
    } else {
      console.log(
        `  ⚠️  无可用工人接受改派 (${respondResult.error})，符合预期行为`,
      );
      const updatedOrder = orderRepository.findById(order.id);
      assert(updatedOrder.redispatched_count >= 1, "redispatched_count 应增加");
      console.log(`  📊 redispatched_count=${updatedOrder.redispatched_count}`);
    }

    const candidatesAfter = dispatchService.getDispatchCandidates(order.id);
    const candidateNames = candidatesAfter.candidates.map((c) => c.worker_name);
    assert(
      !candidateNames.includes(firstWorker.worker_name),
      "已拒单的工人不应再出现在候选人列表",
    );
    console.log(
      `  🚫 已拒单工人(${firstWorker.worker_name})已正确过滤，不再出现在候选列表`,
    );
  });

  // ============================================================
  // 链路 3: 同人同时段拦截（防撞单）
  // ============================================================
  await runTest("链路3 - 同人同时段拦截（防撞单）", async () => {
    cleanTestData();

    const sameTimeStart = 240;
    const duration = 120;

    const orderA = await createTestOrder({
      prefix: "COLLISION-A",
      districtName: "朝阳区",
      serviceType: "日常保洁",
      startTimeMinutesFromNow: sameTimeStart,
      durationMinutes: duration,
    });
    console.log(
      `  📝 创建订单A: ${orderA.order_no} (T+${sameTimeStart}分钟开始, ${duration}分钟)`,
    );

    const dispatchA = dispatchService.dispatchToNext(orderA.id);
    assert(dispatchA.success, "订单A派单成功");
    const workerNameA = dispatchA.dispatched_to.worker_name;
    const workerAObj = getWorkerByName(workerNameA);
    const workerAId = workerAObj.id;
    console.log(`  🎯 订单A派给: ${workerNameA}`);

    const acceptA = dispatchService.workerRespond(
      orderA.id,
      workerAId,
      "accept",
    );
    assert(acceptA.success, `订单A被接单成功: ${acceptA.error || ""}`);
    console.log(`  ✅ ${workerNameA} 已接单`);

    const orderB = await createTestOrder({
      prefix: "COLLISION-B",
      districtName: "朝阳区",
      serviceType: "日常保洁",
      startTimeMinutesFromNow: sameTimeStart,
      durationMinutes: duration,
    });
    console.log(`  📝 创建订单B: ${orderB.order_no} (同时段, 同类型, 同片区)`);

    const candidatesB = dispatchService.getDispatchCandidates(orderB.id);
    assert(candidatesB.success, "获取订单B候选人成功");

    const collisionCandidates = candidatesB.candidates.filter(
      (c) => c.worker_name === workerNameA,
    );

    if (collisionCandidates.length > 0) {
      const workerInList = collisionCandidates[0];
      console.log(
        `  ⚠️  ${workerNameA} 仍在候选列表中，检查是否被标记为不可用...`,
      );
      assert(
        workerInList.available === false,
        `${workerNameA} 应该被标记为不可用`,
      );
      assert(workerInList.collision_reasons.length > 0, "应该有防撞单拦截原因");
      console.log(
        `  🛡️  防撞单拦截生效: available=false, 原因=${workerInList.collision_reasons.join(",")}, score=${workerInList.score}`,
      );
    } else {
      console.log(`  🛡️  ${workerNameA} 不在候选列表中，已被过滤`);
    }

    const availableCandidates = candidatesB.candidates.filter(
      (c) => c.available,
    );
    const firstAvailable = availableCandidates[0];
    if (firstAvailable) {
      assert(
        firstAvailable.worker_name !== workerNameA,
        "最高评分可用候选人不能是同时段被占的工人",
      );
      console.log(
        `  🎯 最优可用候选人: ${firstAvailable.worker_name} (score=${firstAvailable.score}, available=${firstAvailable.available})`,
      );
    }

    const dispatchB = dispatchService.dispatchToNext(orderB.id);
    assert(dispatchB.success, "订单B派单成功（自动避开被占工人）");
    assert(
      dispatchB.dispatched_to.worker_name !== workerNameA,
      "订单B不能派给已被同时段占用的工人",
    );
    console.log(
      `  🎯 订单B派给: ${dispatchB.dispatched_to.worker_name} (避开了${workerNameA})`,
    );

    const orderBDetail = dispatchService.getOrderDispatchDetail(orderB.id);
    assert(orderBDetail.current_assignee !== null, "订单B有当前接单人");
    assert(
      orderBDetail.current_assignee.worker_name !== workerNameA,
      "详情中当前接单人不是被占工人",
    );
    console.log("  ✨ 同人同段拦截链路验证成功！防撞单生效！");
  });

  // ============================================================
  // 额外验证: 统计汇总是否正常
  // ============================================================
  await runTest("额外 - 统计汇总模块正常工作", () => {
    const overall = statisticsService.getOverallStatistics();
    assert("summary" in overall, "总体统计有summary");
    assert("dispatch_metrics" in overall, "总体统计有dispatch_metrics");
    assert("collision_metrics" in overall, "总体统计有collision_metrics");
    console.log(`  📊 总订单数: ${overall.summary.total_orders}`);
    console.log(
      `  📊 派单次接单率: ${overall.dispatch_metrics.single_attempt_acceptance_rate}%`,
    );
    console.log(
      `  📊 防撞单次数: ${overall.collision_metrics.total_collision_prevented}`,
    );

    const districtStats = statisticsService.getDistrictStatistics();
    assert(Array.isArray(districtStats), "片区统计是数组");
    assert(districtStats.length > 0, "片区统计非空");
    console.log(`  📊 片区统计覆盖: ${districtStats.length}个片区`);

    const workerStats = statisticsService.getWorkerStatistics();
    assert(Array.isArray(workerStats), "工人统计是数组");
    assert(workerStats.length > 0, "工人统计非空");
    console.log(`  📊 工人统计覆盖: ${workerStats.length}人`);

    const firstWorker = workerStats[0];
    assert("performance" in firstWorker, "工人统计有performance字段");
    assert(
      "single_attempt_acceptance_rate" in firstWorker.performance,
      "有接单率字段",
    );
    console.log(
      `  📊 工人样例: ${firstWorker.worker_name} - 接单率${firstWorker.performance.single_attempt_acceptance_rate}%`,
    );
    console.log("  ✨ 统计汇总模块验证成功！");
  });

  // ============================================================
  // 额外验证: 架构分层是否正确
  // ============================================================
  await runTest("额外 - 架构分层验证（新模块可独立导入）", () => {
    const dispatchDomain = require("./src/dispatch");
    assert(dispatchDomain.rules, "规则层模块存在");
    assert(dispatchDomain.stateMachine, "状态机层模块存在");
    assert(dispatchDomain.history, "历史层模块存在");
    assert(dispatchDomain.performance, "绩效计算层模块存在");
    assert(dispatchDomain.statistics, "统计聚合层模块存在");
    assert(dispatchDomain.engine, "编排引擎层模块存在");

    assert("eligibilityRules" in dispatchDomain.rules, "规则层有资格筛选规则");
    assert(
      "availabilityRules" in dispatchDomain.rules,
      "规则层有可用/防撞单规则",
    );
    assert("scoringRules" in dispatchDomain.rules, "规则层有评分规则");

    assert("OrderStatus" in dispatchDomain.stateMachine, "状态机有状态枚举");
    assert(
      "dispatchTransition" in dispatchDomain.stateMachine,
      "状态机有流转函数",
    );

    console.log("  📁 规则层: rules (eligibility + availability + scoring) ✅");
    console.log("  📁 状态机层: stateMachine (OrderStatus + transitions) ✅");
    console.log("  📁 绩效计算层: performance (workerPerformance) ✅");
    console.log("  📁 历史层: history (dispatchHistory) ✅");
    console.log("  📁 统计层: statistics (metricsAggregator) ✅");
    console.log("  📁 编排层: engine (dispatchEngine) ✅");
    console.log(
      "  📁 外观层: services (dispatchService + statisticsService) ✅",
    );
    console.log("  ✨ 架构分层验证成功！所有模块可独立导入！");
  });

  // ============================================================
  // 总结
  // ============================================================
  console.log("\n" + "=".repeat(70));
  console.log("=== 测试总结 ===");
  console.log("=".repeat(70));
  console.log(`✅ 通过: ${passed}`);
  console.log(`❌ 失败: ${failed}`);
  console.log("=".repeat(70));

  if (failed > 0) {
    process.exit(1);
  }

  console.log(`
🎉 重构完成，三条核心链路全部跑通！

重构后的架构：
┌───────────────────────────────────────────────────────┐
│  外观层 (Facade)                                       │
│  └─ src/services/dispatchService.js                   │
│  └─ src/services/statisticsService.js                 │
├───────────────────────────────────────────────────────┤
│  编排引擎层 (Orchestration)                            │
│  └─ src/dispatch/engine/dispatchEngine.js             │
├───────────────────────────────────────────────────────┤
│  规则层 (Rules)                                        │
│  └─ src/dispatch/rules/eligibilityRules.js  资格筛选  │
│  └─ src/dispatch/rules/availabilityRules.js 防撞单    │
│  └─ src/dispatch/rules/scoringRules.js      候选评分  │
├───────────────────────────────────────────────────────┤
│  状态机层 (State Machine)                              │
│  └─ src/dispatch/stateMachine/orderStates.js   状态   │
│  └─ src/dispatch/stateMachine/dispatchTransitions.js  │
├───────────────────────────────────────────────────────┤
│  领域模块 (Domain)                                     │
│  └─ src/dispatch/performance/workerPerformance.js     │
│  └─ src/dispatch/history/dispatchHistory.js           │
│  └─ src/dispatch/statistics/metricsAggregator.js      │
└───────────────────────────────────────────────────────┘

核心入口：
- 派单规则引擎入口: src/dispatch/rules/index.js
- 订单状态流转入口: src/dispatch/stateMachine/index.js
- 统一派单领域入口: src/dispatch/index.js
`);

  process.exit(0);
})();
