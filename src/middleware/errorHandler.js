module.exports = function errorHandler(err, req, res, next) {
  console.error("[ERROR]", err);
  res.status(500).json({
    code: 500,
    error: "INTERNAL_SERVER_ERROR",
    message: err.message || String(err),
  });
};
