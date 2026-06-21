const {
  eligibilityRules,
  EligibilityError,
  MAX_CROSS_DISTRICT_KM,
} = require("./eligibilityRules");
const availabilityRules = require("./availabilityRules");
const scoringRules = require("./scoringRules");

module.exports = {
  eligibilityRules,
  EligibilityError,
  MAX_CROSS_DISTRICT_KM,
  availabilityRules,
  scoringRules,
};
