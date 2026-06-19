const db = require("./src/db/connection");
const { v4: uuidv4 } = require("uuid");
const workerRepository = require("./src/repositories/workerRepository");
const districtRepository = require("./src/repositories/districtRepository");

const hd = districtRepository.findByName("海淀区");
console.log("海淀区 id:", hd.id);

const extra = [
  {
    name: "钱阿姨",
    phone: "13800000012",
    skills: ["日常保洁", "深度保洁", "做饭"],
    max: 3,
  },
  {
    name: "马阿姨",
    phone: "13800000013",
    skills: ["日常保洁", "家电清洗"],
    max: 2,
  },
  {
    name: "朱阿姨",
    phone: "13800000014",
    skills: ["日常保洁", "老人陪护"],
    max: 3,
  },
  {
    name: "胡阿姨",
    phone: "13800000015",
    skills: ["日常保洁", "深度保洁"],
    max: 2,
  },
  {
    name: "林阿姨",
    phone: "13800000016",
    skills: ["日常保洁", "做饭"],
    max: 3,
  },
  {
    name: "何阿姨",
    phone: "13800000017",
    skills: ["日常保洁", "深度保洁"],
    max: 2,
  },
];

extra.forEach((w) => {
  try {
    workerRepository.create({
      id: uuidv4(),
      name: w.name,
      phone: w.phone,
      district_id: hd.id,
      skills: w.skills,
      max_concurrent: w.max,
    });
    console.log("  Added:", w.name, w.phone);
  } catch (e) {
    console.log("  Skip (存在):", w.name);
  }
});

console.log(
  "Total workers:",
  db.prepare("SELECT COUNT(*) AS c FROM workers").get().c,
);
console.log("Done.");
