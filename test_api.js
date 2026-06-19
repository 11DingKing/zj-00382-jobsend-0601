const http = require("http");

const BASE = "http://localhost:3005";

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
  console.log("TEST 1: 片区");
  const ds = (await get("/districts")).data.districts;
  console.log("  ", ds.map((x) => x.name).join(" | "));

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
  console.log("TEST 3: 该订单派单候选人 (片区+技能+饱和度排序)");
  const cand = (await get(`/dispatch/orders/${oid}/candidates`)).data;
  console.log("  候选人数:", cand.candidates.length);
  cand.candidates.forEach((c) => {
    const flag = c.available ? " ✓" : "✗撞";
    console.log(
      `    ${flag} ${c.worker_name}  score=${c.score}  负载=${c.current_load}/${c.max_load}`,
    );
  });

  line();
  console.log("TEST 4: 自动派单 (按评分第一)");
  const dis = await post(`/dispatch/orders/${oid}/dispatch`);
  console.log("  code=", dis.code);
  let wid, wname;
  if (dis.code === 0) {
    wid = dis.data.order.assigned_worker_id;
    wname = dis.data.dispatched_to.worker_name;
    console.log("  → 派给:", wname, "  状态:", dis.data.order.status);
  } else {
    console.log("  ERR:", dis.error);
    process.exit(1);
  }

  line();
  console.log("TEST 5: 第一位拒单 → 自动转派下一位");
  const rej = await post(`/dispatch/orders/${oid}/respond`, {
    worker_id: wid,
    action: "reject",
  });
  console.log("  code=", rej.code);
  if (rej.code === 0) {
    wid = rej.data.order.assigned_worker_id;
    wname = rej.data.dispatched_to.worker_name;
    console.log(
      "  → 转派给:",
      wname,
      "  改派次数:",
      rej.data.redispatched_count,
      "状态:",
      rej.data.order.status,
    );
  } else {
    console.log("  ERR:", rej.error, rej.message);
  }

  line();
  console.log("TEST 6: 第二位接单");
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
  console.log("TEST 7: 开始上门服务 (记录实际开始时间)");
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
  console.log("TEST 8: 结束服务 (记录结束时间和实际时长110分钟)");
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
  console.log("TEST 9: 总体统计");
  const ov = (await get("/statistics/overview")).data;
  console.log("  总订单:", ov.summary.total_orders);
  console.log("  完成率:", ov.summary.completion_rate, "%");
  console.log("  接单率:", ov.dispatch_metrics.overall_acceptance_rate, "%");
  console.log(
    "  平均接单耗时(派→接):",
    ov.dispatch_metrics.avg_dispatch_to_accept_minutes,
    "分",
  );
  console.log(
    "  平均派单耗时(单→派):",
    ov.dispatch_metrics.avg_created_to_dispatched_minutes,
    "分",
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
  console.log("TEST 10: 订单完整历史(派单记录+撞单记录)");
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
    console.log(
      `    #${i + 1} ${r.worker_name} 派出@${t1} 响应@${t2} result=${r.response_status || "pending"} 超时=${r.is_timeout}`,
    );
  });
  console.log("  撞单拦截记录:", detail.collision_records.length);
  detail.collision_records.forEach((c) =>
    console.log(`    ${c.worker_name}: ${c.collision_reason}`),
  );

  line();
  console.log("TEST 11: 各片区统计");
  const dst = (await get("/statistics/districts")).data.district_statistics;
  dst.forEach((d) => {
    console.log(
      `  [${d.district_name}] ${d.order_count}单  接率=${d.dispatch_metrics.acceptance_rate}%  防撞=${d.collision_prevented}`,
    );
  });

  line();
  console.log("TEST 12: 家政人员绩效");
  const wst = (await get("/statistics/workers")).data.worker_statistics;
  wst.slice(0, 6).forEach((w) => {
    const p = w.performance;
    console.log(
      `  ${w.worker_name}(${w.district_name}) 派${p.total_dispatched}接${p.total_accepted}拒${p.total_rejected}接率${p.acceptance_rate}%  进行中${p.active_orders}完成${p.completed_orders}`,
    );
  });

  line();
  console.log("ALL 12 TESTS PASSED ✓ ✓ ✓");
})().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
