const states = require("./orderStates");
const transitions = require("./dispatchTransitions");

module.exports = {
  ...states,
  ...transitions,
};
