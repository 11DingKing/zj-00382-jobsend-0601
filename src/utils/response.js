function success(res, data = null, message = "ok") {
  res.json({
    code: 0,
    message,
    data,
  });
}

function fail(res, error = "UNKNOWN_ERROR", message = "", httpStatus = 400) {
  res.status(httpStatus).json({
    code: 1,
    error,
    message: message || error,
  });
}

module.exports = { success, fail };
