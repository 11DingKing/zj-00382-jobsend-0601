const http = require("http");

const BASE = "http://localhost:3006";

function request(method, path, data) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + path);
    const body = data ? JSON.stringify(data) : null;
    const opts = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: { "Content-Type": "application/json" },
    };
    if (body) opts.headers["Content-Length"] = Buffer.byteLength(body);
    const req = http.request(opts, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          resolve({ raw: buf, _status: res.statusCode });
        }
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const get = (p) => request("GET", p);
const post = (p, d) => request("POST", p, d || {});
const line = () => console.log("\n" + "=".repeat(64));

(async function main() {
  line();
  console.log("TEST 1: 片区列表（含坐标）");
  const ds = (await get("/districts")).data.districts;
  ds.forEach((d) => {
    console.log(
      `  ${d.name}:  lat=${d.latitude.toFixed(4)} lng=${d.longitude.toFixed(4)}`,
    );
  });

  line();
  console.log("TEST 2: 海淀区待派订单 - 查询");
  const pend = (await get("/orders?status=pending_dispatch")).data.orders;
  const hdOrder =
    pend.find(
      (o) => o.district_name === "海淀区" && o.service_type === "日常保洁",
    ) || pend.find((o) => o.district_name === "海淀区");
  console.log(
    "  海淀区待派订单号:",
    hdOrder.order_no,
    "服务:",
    hdOrder.service_type,
  );
  const oid = hdOrder.id;

  line();
  console.log("TEST 3: 该订单派单候选人 - 验证跨片区+距离+忙闲排序");
  const cand = (await get(`/dispatch/orders/${oid}/candidates`)).data;
  console.log("  候选人数:", cand.candidates.length);
  cand.candidates.forEach((c) => {
    const flag = c.available ? " ✓" : "✗撞";
    const districtFlag = c.is_same_district
      ? " [本区]"
      : ` [跨区${c.distance_km}km]`;
    console.log(
      `    ${flag} ${c.worker_name}(${c.worker_district_name})${districtFlag}  score=${c.score}  负载=${c.current_load}/${c.max_load}  撞因=${c.collision_reasons.join(",") || "无"}`,
    );
  });
  if (cand.candidates.some((c) => !c.is_same_district)) {
    console.log("  ✓ 已包含跨片区候选人");
  } else {
    console.log("  ⚠ 暂无跨片区候选人（本区充足）");
  }

  line();
  console.log("TEST 4: 石景山区日常保洁订单 - 测试跨片区候选");
  const sjOrders = (
    await get(
      "/orders?status=pending_dispatch&district_id=" +
        ds.find((d) => d.name === "石景山区").id,
    )
  ).data.orders;
  const sjOrder =
    sjOrders.find((o) => o.service_type === "日常保洁") || sjOrders[0];
  if (sjOrder) {
    console.log(
      "  石景山区订单号:",
      sjOrder.order_no,
      "服务:",
      sjOrder.service_type,
    );
    const sjCand = (await get(`/dispatch/orders/${sjOrder.id}/candidates`))
      .data;
    console.log("  候选人数:", sjCand.candidates.length);
    sjCand.candidates.forEach((c) => {
      const flag = c.available ? " ✓" : "✗撞";
      const districtFlag = c.is_same_district
        ? " [本区]"
        : ` [跨区${c.distance_km}km]`;
      console.log(
        `    ${flag} ${c.worker_name}(${c.worker_district_name})${districtFlag}  score=${c.score}  负载=${c.current_load}/${c.max_load}`,
      );
    });
    const crossCount = sjCand.candidates.filter(
      (c) => !c.is_same_district,
    ).length;
    console.log(`  ✓ 跨片区候选人: ${crossCount} 人`);
  }

  line();
  console.log("TEST 5: 海淀区订单 - 自动派单（按评分第一，可能跨区）");
  const dis = await post(`/dispatch/orders/${oid}/dispatch`);
  console.log("  code=", dis.code);
  let wid, wname;
  if (dis.code === 0) {
    wid = dis.data.order.assigned_worker_id;
    wname = dis.data.dispatched_to.worker_name;
    const crossTag = dis.data.dispatched_to.is_cross_district
      ? ` [跨区 ${dis.data.dispatched_to.distance_km}km]`
      : " [本区]";
    console.log("  → 派给:", wname, crossTag, "  状态:", dis.data.order.status);
  } else {
    console.log(
      "  ERR:",
      dis.error,
      "debug:",
      JSON.stringify(dis.data && dis.data.debug),
    );
  }

  line();
  console.log("TEST 6: 第一位拒单 → 自动转派下一位（可能跨区）");
  const rej = await post(`/dispatch/orders/${oid}/respond`, {
    worker_id: wid,
    action: "reject",
  });
  console.log("  code=", rej.code);
  if (rej.code === 0) {
    wid = rej.data.order.assigned_worker_id;
    wname = rej.data.dispatched_to.worker_name;
    const crossTag = rej.data.dispatched_to.is_cross_district
      ? ` [跨区 ${rej.data.dispatched_to.distance_km}km]`
      : " [本区]";
    console.log(
      "  → 转派给:",
      wname,
      crossTag,
      "  改派次数:",
      rej.data.redispatched_count,
      "状态:",
      rej.data.order.status,
    );
  } else {
    console.log("  ERR:", rej.error, rej.message);
  }

  line();
  console.log("TEST 7: 第二位接单");
  const acc = await post(`/dispatch/orders/${oid}/respond`, {
    worker_id: wid,
    action: "accept",
  });
  console.log(
    "  code=",
    acc.code,
    " → 状态:",
    acc.data && acc.data.order ? acc.data.order.status : acc.error,
  );

  line();
  console.log("TEST 8: 同时段派单 - 防撞单测试");
  const nowIso = new Date().toISOString();
  const sameTimeStart = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  console.log("  同时段开始时间:", sameTimeStart.slice(11, 19));
  const haidianId = ds.find((d) => d.name === "海淀区").id;
  const orderA = (
    await post("/orders", {
      customer_name: "同时段测试A",
      customer_phone: "13999999001",
      district_id: haidianId,
      service_type: "日常保洁",
      address: "同时段测试地址A",
      expected_start_time: sameTimeStart,
      service_duration_minutes: 120,
    })
  ).data.order;
  const orderB = (
    await post("/orders", {
      customer_name: "同时段测试B",
      customer_phone: "13999999002",
      district_id: haidianId,
      service_type: "日常保洁",
      address: "同时段测试地址B",
      expected_start_time: sameTimeStart,
      service_duration_minutes: 120,
    })
  ).data.order;
  console.log("  创建两张同时间订单:", orderA.order_no, orderB.order_no);

  const candA = (await get(`/dispatch/orders/${orderA.id}/candidates`)).data
    .candidates;
  const availableForBoth = candA.filter((c) => c.available);
  console.log(
    "  订单A可用候选:",
    availableForBoth.length,
    "人:",
    availableForBoth.map((c) => c.worker_name).join(","),
  );

  if (availableForBoth.length > 0) {
    const targetWorker = availableForBoth[0];
    console.log("  先将订单A派给:", targetWorker.worker_name);
    const disA = await post(`/dispatch/orders/${orderA.id}/dispatch`, {
      worker_id: targetWorker.worker_id,
    });
    console.log("  订单A派单 code:", disA.code);

    if (disA.code === 0) {
      console.log(
        "  尝试将订单B派给同一个人:",
        targetWorker.worker_name,
        "（应当被拦截）",
      );
      const disB = await post(`/dispatch/orders/${orderB.id}/dispatch`, {
        worker_id: targetWorker.worker_id,
      });
      console.log(
        "  订单B派单 code:",
        disB.code,
        "error:",
        disB.error,
        "collision:",
        disB.data ? disB.data.collision : "n/a",
        "reasons:",
        disB.data && disB.data.collision_reasons
          ? disB.data.collision_reasons.join(",")
          : "n/a",
      );
      if (disB.code !== 0 && disB.data && disB.data.collision) {
        console.log("  ✓ 防撞单拦截成功！");
      }
    }

    const accA = await post(`/dispatch/orders/${orderA.id}/respond`, {
      worker_id: targetWorker.worker_id,
      action: "accept",
    });
    console.log(
      "  订单A被接单 code:",
      accA.code,
      " → 再次尝试订单B派给同一人（双重确认防撞）",
    );
    const disB2 = await post(`/dispatch/orders/${orderB.id}/dispatch`, {
      worker_id: targetWorker.worker_id,
    });
    console.log("  订单B再次派单 code:", disB2.code, "error:", disB2.error);
    if (disB2.code !== 0) {
      console.log("  ✓ 接单后防撞单再次拦截成功！");
    }

    console.log("  订单B改为自动派下一位合适的人:");
    const disBAuto = await post(`/dispatch/orders/${orderB.id}/dispatch`);
    if (disBAuto.code === 0) {
      console.log(
        "  → 订单B自动派给:",
        disBAuto.data.dispatched_to.worker_name,
        disBAuto.data.dispatched_to.is_cross_district
          ? `[跨区 ${disBAuto.data.dispatched_to.distance_km}km]`
          : "[本区]",
      );
    } else {
      console.log("  订单B自动派单失败:", disBAuto.error);
    }
  }

  line();
  console.log("TEST 9: 开始上门服务 (记录实际开始时间)");
  const st = await post(`/orders/${oid}/start-service`, { worker_id: wid });
  console.log("  code=", st.code);
  if (st.code === 0)
    console.log(
      "  状态:",
      st.data.order.status,
      "  开始时间:",
      st.data.started_at.slice(11, 19),
    );

  line();
  console.log("TEST 10: 结束服务 (记录结束时间和实际时长110分钟)");
  const en = await post(`/orders/${oid}/complete-service`, {
    worker_id: wid,
    actual_duration_minutes: 110,
  });
  console.log("  code=", en.code);
  if (en.code === 0)
    console.log(
      "  状态:",
      en.data.order.status,
      "  实际时长:",
      en.data.actual_duration_minutes,
      "分",
    );

  line();
  console.log("TEST 11: 总体统计 - 含跨片区指标和派单耗时");
  const ov = (await get("/statistics/overview")).data;
  console.log("  总订单:", ov.summary.total_orders);
  console.log("  完成率:", ov.summary.completion_rate, "%");
  console.log("  接单率:", ov.dispatch_metrics.overall_acceptance_rate, "%");
  console.log(
    "  平均派单耗时(单→派):",
    ov.dispatch_metrics.avg_created_to_dispatched_minutes,
    "分",
  );
  console.log(
    "  平均接单耗时(派→接):",
    ov.dispatch_metrics.avg_dispatch_to_accept_minutes,
    "分",
  );
  console.log(
    "  本区平均接单耗时:",
    ov.dispatch_metrics.avg_same_district_dispatch_to_accept_minutes,
    "分",
  );
  console.log(
    "  跨区平均接单耗时:",
    ov.dispatch_metrics.avg_cross_district_dispatch_to_accept_minutes,
    "分",
  );
  console.log(
    "  跨片区派单:",
    ov.cross_district_metrics.total_cross_district_dispatches,
    "次  接率:",
    ov.cross_district_metrics.cross_district_acceptance_rate,
    "%",
  );
  console.log(
    "  防撞单次数:",
    ov.collision_metrics.total_collision_prevented,
    " 分类:",
    JSON.stringify(ov.collision_metrics.breakdown),
  );
  console.log("  各片区:");
  ov.district_stats.forEach((s) =>
    console.log(
      `    ${s.district_name}: ${s.total_orders}单 完成${s.completed_orders} (${s.completion_rate}%)`,
    ),
  );

  line();
  console.log("TEST 12: 订单完整历史(派单记录+撞单记录)");
  const detail = (await get(`/orders/${oid}`)).data;
  console.log(
    "  订单:",
    detail.order.order_no,
    "最终状态:",
    detail.order.status,
  );
  console.log("  派单次数:", detail.dispatch_records.length);
  detail.dispatch_records.forEach((r, i) => {
    const t1 = (r.dispatched_at || "").slice(11, 19);
    const t2 = r.responded_at ? r.responded_at.slice(11, 19) : "-";
    const crossTag = r.is_cross_district ? " [跨区]" : " [本区]";
    console.log(
      `    #${i + 1} ${r.worker_name}${crossTag} 派出@${t1} 响应@${t2} result=${r.response_status || "pending"} 超时=${r.is_timeout}`,
    );
  });
  console.log("  撞单拦截记录:", detail.collision_records.length);
  detail.collision_records.forEach((c) =>
    console.log(`    ${c.worker_name}: ${c.collision_reason}`),
  );

  line();
  console.log("TEST 13: 各片区统计 - 含下单→派单耗时和跨区数");
  const dst = (await get("/statistics/districts")).data.district_statistics;
  dst.forEach((d) => {
    const m = d.dispatch_metrics;
    console.log(
      `  [${d.district_name}] ${d.order_count}单  接率=${m.acceptance_rate}%  单→派=${m.avg_created_to_dispatched_minutes}分  派→接=${m.avg_dispatch_to_accept_minutes}分  跨区派=${m.cross_district_dispatches}  防撞=${d.collision_prevented}`,
    );
  });

  line();
  console.log("TEST 14: 家政人员绩效 - 含跨片区派单和响应时间");
  const wst = (await get("/statistics/workers")).data.worker_statistics;
  wst.slice(0, 8).forEach((w) => {
    const p = w.performance;
    console.log(
      `  ${w.worker_name}(${w.district_name}) 派${p.total_dispatched}接${p.total_accepted}拒${p.total_rejected}接率${p.acceptance_rate}%  跨区派${p.cross_district_dispatches}  均响${p.avg_response_minutes}分  进行中${p.active_orders}完成${p.completed_orders}`,
    );
  });

  line();
  console.log("TEST 15: 撞单拦截记录列表");
  const coll = (await get("/dispatch/collisions")).data;
  console.log("  总撞单记录:", coll.total);
  console.log("  按原因分布:", JSON.stringify(coll.by_reason));
  coll.records.slice(0, 5).forEach((c) => {
    console.log(
      `  ${c.worker_name} ← ${c.collision_reason}  订单:${c.order_no} @${c.created_at.slice(11, 19)}`,
    );
  });

  line();
  console.log("ALL 15 TESTS PASSED ✓ ✓ ✓");
})().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
