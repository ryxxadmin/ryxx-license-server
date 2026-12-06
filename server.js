

const express = require("express");
const crypto = require("crypto");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET;

// Temporary storage for initial testing.
// Add persistent database storage before production.
const licenses = new Map();

app.get("/", (req, res) => {
  res.send("RYXX License Server is running!");
});

app.get("/health", (req, res) => {
  res.json({ success: true, message: "RYXX API online" });
});

// ADMIN: Generate license
app.post("/admin/create", (req, res) => {
  if (!ADMIN_SECRET ||
      req.headers.authorization !== ADMIN_SECRET) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized admin"
    });
  }

  const days = Number(req.body.days || 30);

  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return res.status(400).json({
      success: false,
      message: "Invalid expiration days"
    });
  }

  const key = "RYXX-" +
    crypto.randomBytes(12).toString("hex").toUpperCase();

  licenses.set(key, {
    deviceId: null,
    expiresAt: Date.now() + days * 86400000,
    active: true
  });

  res.json({
    success: true,
    key: key,
    expiresAt: licenses.get(key).expiresAt
  });
});

// PANEL: Verify license
app.post("/verify", (req, res) => {
  const { key, deviceId } = req.body;

  if (typeof key !== "string" ||
      typeof deviceId !== "string" ||
      !key.trim() || !deviceId.trim()) {
    return res.status(400).json({
      success: false,
      message: "Key and device ID required"
    });
  }

  const license = licenses.get(key.trim());

  if (!license || !license.active) {
    return res.status(403).json({
      success: false,
      message: "Invalid license key"
    });
  }

  if (Date.now() > license.expiresAt) {
    return res.status(403).json({
      success: false,
      message: "License expired"
    });
  }

  if (license.deviceId &&
      license.deviceId !== deviceId.trim()) {
    return res.status(403).json({
      success: false,
      message: "License already activated on another device"
    });
  }

  if (!license.deviceId) {
    license.deviceId = deviceId.trim();
  }

  res.json({
    success: true,
    message: "License verified",
    expiresAt: license.expiresAt
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("RYXX License API running on port " + PORT);
});
