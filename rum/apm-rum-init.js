;(function () {
  "use strict";
  var apmServerUrl = "http://192.168.49.2:32200";
  var apm = elasticApm.init({
    serviceName: "boutique-frontend",
    serverUrl: apmServerUrl,
    serviceVersion: "v0.10.4",
    environment: "assessment",
    distributedTracingOrigins: ["http://192.168.49.2"],
    transactionSampleRate: 1.0,
    capturePageLoad: true,
  });
  var sessionId = sessionStorage.getItem("apm_session_id");
  if (!sessionId) {
    sessionId = "sess-" + Math.random().toString(36).substring(2, 11);
    sessionStorage.setItem("apm_session_id", sessionId);
  }
  var deviceType = /Mobi|Android/i.test(navigator.userAgent) ? "mobile" : "desktop";
  apm.addLabels({"session.id": sessionId, "device.type": deviceType, "page.route": window.location.pathname});
})();
