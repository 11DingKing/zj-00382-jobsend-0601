const workerRepository = require("../../repositories/workerRepository");
const { districtRepository } = require("../../repositories/districtRepository");

const MAX_CROSS_DISTRICT_KM = 15;

const EligibilityError = Object.freeze({
  WORKER_OFF_DUTY: "worker_off_duty",
  WORKER_SKILL_MISMATCH: "worker_skill_mismatch",
  WORKER_TOO_FAR: "worker_too_far",
});

const eligibilityRules = {
  MAX_CROSS_DISTRICT_KM,

  checkBasics(worker, serviceType) {
    const errors = [];
    if (worker.status !== "on_duty") {
      errors.push(EligibilityError.WORKER_OFF_DUTY);
    }
    const skills = worker.skills || [];
    if (!skills.includes(serviceType)) {
      errors.push(EligibilityError.WORKER_SKILL_MISMATCH);
    }
    return { eligible: errors.length === 0, errors };
  },

  checkDistance(workerDistrictId, orderDistrictId, maxKm = MAX_CROSS_DISTRICT_KM) {
    const distanceKm = districtRepository.getDistanceKm(
      orderDistrictId,
      workerDistrictId,
    );
    const isSameDistrict = workerDistrictId === orderDistrictId;
    const eligible = isSameDistrict || distanceKm <= maxKm;
    return {
      eligible,
      distanceKm,
      isSameDistrict,
      maxKm,
      error: eligible ? null : EligibilityError.WORKER_TOO_FAR,
    };
  },

  findEligibleCandidates(orderDistrictId, serviceType, maxKm = MAX_CROSS_DISTRICT_KM) {
    return workerRepository.findEligibleForDispatch(
      orderDistrictId,
      serviceType,
      maxKm,
    );
  },

  validateWorkerForOrder(worker, order, maxKm = MAX_CROSS_DISTRICT_KM) {
    const basics = this.checkBasics(worker, order.service_type);
    if (!basics.eligible) {
      return { eligible: false, errors: basics.errors };
    }
    const distance = this.checkDistance(
      worker.district_id,
      order.district_id,
      maxKm,
    );
    if (!distance.eligible) {
      return {
        eligible: false,
        errors: [distance.error],
        distanceKm: distance.distanceKm,
        maxKm: distance.maxKm,
      };
    }
    return {
      eligible: true,
      distanceKm: distance.distanceKm,
      isSameDistrict: distance.isSameDistrict,
    };
  },
};

module.exports = { eligibilityRules, EligibilityError, MAX_CROSS_DISTRICT_KM };
