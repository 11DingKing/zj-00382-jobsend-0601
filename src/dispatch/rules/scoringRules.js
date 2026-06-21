const dispatchRecordRepository = require("../../repositories/dispatchRecordRepository");
const availabilityRules = require("./availabilityRules");
const { eligibilityRules } = require("./eligibilityRules");
const {
  computeWorkerPerformance,
} = require("../performance/workerPerformance");

const ScoringWeights = Object.freeze({
  EXACT_SKILL_MATCH: 100,
  SAME_DISTRICT_BONUS: 20,
  DISTANCE_PENALTY_PER_KM: 3,
  MAX_DISTANCE_PENALTY: 40,
  LOAD_BALANCE: 50,
  SKILL_COUNT_BONUS_MULTIPLIER: 10,
  ACCEPTANCE_RATE_BONUS_MULTIPLIER: 30,
  RESPONSE_SPEED_MAX_BONUS: 20,
  RESPONSE_SPEED_BASE: 10,
  EXPERIENCE_PER_ORDER: 0.5,
  MAX_EXPERIENCE_BONUS: 20,
  UNAVAILABLE_PENALTY: 1000,
  SKIPPED_PENALTY: 500,
});

function buildScoreComponents(worker, order, performance, skipped = false) {
  const currentLoad = availabilityRules.getWorkerCurrentLoad(
    worker.id,
    order.id,
  );
  const saturationRatio =
    worker.max_concurrent > 0 ? currentLoad / worker.max_concurrent : 1;
  const skills = worker.skills || [];
  const exactSkillMatch = skills.includes(order.service_type) ? 1 : 0;
  const skillCountBonus = skills.length > 0 ? 1 / skills.length : 0;

  const distanceKm = worker.distance_km || 0;
  const isSameDistrict = worker.is_same_district;
  const distancePenalty = isSameDistrict
    ? 0
    : Math.min(
        distanceKm * ScoringWeights.DISTANCE_PENALTY_PER_KM,
        ScoringWeights.MAX_DISTANCE_PENALTY,
      );
  const sameDistrictBonus = isSameDistrict
    ? ScoringWeights.SAME_DISTRICT_BONUS
    : 0;

  const availability = availabilityRules.checkWorkerAvailability(worker, order);

  const acceptanceBonus =
    (performance.acceptance_rate / 100) *
    ScoringWeights.ACCEPTANCE_RATE_BONUS_MULTIPLIER;
  const speedBonus =
    performance.avg_response_minutes > 0
      ? Math.max(
          0,
          ScoringWeights.RESPONSE_SPEED_MAX_BONUS -
            performance.avg_response_minutes,
        )
      : ScoringWeights.RESPONSE_SPEED_BASE;
  const experienceBonus = Math.min(
    performance.total_completed_orders * ScoringWeights.EXPERIENCE_PER_ORDER,
    ScoringWeights.MAX_EXPERIENCE_BONUS,
  );

  return {
    exactSkillMatch,
    skillCountBonus,
    sameDistrictBonus,
    distancePenalty,
    loadBalance: (1 - saturationRatio) * ScoringWeights.LOAD_BALANCE,
    acceptanceBonus,
    speedBonus,
    experienceBonus,
    unavailablePenalty: availability.available
      ? 0
      : ScoringWeights.UNAVAILABLE_PENALTY,
    skippedPenalty: skipped ? ScoringWeights.SKIPPED_PENALTY : 0,
    availability,
    saturationRatio,
    currentLoad,
    distanceKm,
    isSameDistrict,
    skipped,
    performance,
  };
}

function computeScore(components) {
  return (
    components.exactSkillMatch * ScoringWeights.EXACT_SKILL_MATCH +
    components.sameDistrictBonus +
    components.loadBalance +
    components.skillCountBonus * ScoringWeights.SKILL_COUNT_BONUS_MULTIPLIER -
    components.distancePenalty +
    components.acceptanceBonus +
    components.speedBonus +
    components.experienceBonus +
    components.unavailablePenalty +
    components.skippedPenalty
  );
}

function getExcludedWorkerIds(orderId) {
  const dispatched = new Set(
    dispatchRecordRepository.findByOrderId(orderId).map((r) => r.worker_id),
  );
  const rejected = new Set(
    dispatchRecordRepository.findRejectedWorkerIdsByOrderId(orderId),
  );
  return { dispatched, rejected };
}

function scoreCandidates(candidates, order, skippedWorkerIds = new Set()) {
  const { dispatched, rejected } = getExcludedWorkerIds(order.id);

  const scored = candidates
    .filter((w) => !dispatched.has(w.id))
    .filter((w) => !rejected.has(w.id))
    .map((w) => {
      const performance = computeWorkerPerformance(w.id);
      const isSkipped = skippedWorkerIds.has(w.id);
      const components = buildScoreComponents(w, order, performance, isSkipped);
      const score = computeScore(components);

      return {
        worker: w,
        score,
        saturationRatio: components.saturationRatio,
        currentLoad: components.currentLoad,
        maxLoad: w.max_concurrent,
        available: components.availability.available,
        collisionReasons: components.availability.reasons,
        distanceKm: components.distanceKm,
        isSameDistrict: components.isSameDistrict,
        districtName: w.district_name,
        isSkipped,
        performance,
      };
    });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function getCandidatesWithScores(order, skippedWorkerIds = new Set()) {
  const candidates = eligibilityRules.findEligibleCandidates(
    order.district_id,
    order.service_type,
    eligibilityRules.MAX_CROSS_DISTRICT_KM,
  );
  return scoreCandidates(candidates, order, skippedWorkerIds);
}

module.exports = {
  ScoringWeights,
  buildScoreComponents,
  computeScore,
  scoreCandidates,
  getCandidatesWithScores,
  getExcludedWorkerIds,
};
