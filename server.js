

const express = require("express");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const app = express();
app.use(express.json({ limit: "20kb" }));

const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET;

if (!ADMIN_SECRET || ADMIN_SECRET.length < 12) {
  throw new Error("Set ADMIN_SECRET to a secret of at least 12 characters");
}

// Persistent database
const db = new Database(
  process.env.DB_PATH || "./licenses.db"
);

db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS licenses (
    key TEXT PRIMARY KEY,
    device_id TEXT,
    expires_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )
`);

function adminAuth(req, res, next) {
  const token = req.headers.authorization || "";
  const expected = "Bearer " + ADMIN_SECRET;

  const suppliedBuffer = Buffer.from(token);
  const expectedBuffer = Buffer.from(expected);

  if (
    suppliedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
  ) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized admin"
    });
  }

  next();
}

app.get("/", (req, res) => {
  res.send("RYXX License Server is running!");
});

app.get("/health", (req, res) => {
  res.json({
    success: true,
    message: "RYXX API online"
  });
});

// ADMIN LOGIN
app.post("/admin/login", (req, res) => {
  const password = req.body.password;

  if (typeof password !== "string") {
    return res.status(400).json({
      success: false,
      message: "Password required"
    });
  }

  const supplied = Buffer.from(password);
  const expected = Buffer.from(ADMIN_SECRET);

  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
    return res.status(401).json({
      success: false,
      message: "Incorrect admin password"
    });
  }

  res.json({
    success: true,
    message: "RYXX ADMIN login successful",
    token: ADMIN_SECRET
  });
});

// ADMIN: CREATE LICENSE
app.post("/admin/create", adminAuth, (req, res) => {
  const days = Number(req.body.days || 30);

  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return res.status(400).json({
      success: false,
      message: "Invalid expiration days"
    });
  }

  const key = "RYXX-" +
    crypto.randomBytes(12).toString("hex").toUpperCase();

  const expiresAt = Date.now() + days * 86400000;

  db.prepare(`
    INSERT INTO licenses
    (key, device_id, expires_at, active, created_at)
    VALUES (?, NULL, ?, 1, ?)
  `).run(key, expiresAt, Date.now());

  res.json({
    success: true,
    key,
    expiresAt,
    message: "License created"
  });
});

// ADMIN: LIST LICENSES
app.get("/admin/licenses", adminAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT key, device_id, expires_at, active, created_at
    FROM licenses
    ORDER BY created_at DESC
  `).all();

  res.json({
    success: true,
    licenses: rows
  });
});

// ADMIN: REVOKE LICENSE
app.post("/admin/revoke", adminAuth, (req, res) => {
  const key = req.body.key;

  if (typeof key !== "string" || !key.trim()) {
    return res.status(400).json({
      success: false,
      message: "License key required"
    });
  }

  const result = db.prepare(`
    UPDATE licenses
    SET active = 0
    WHERE key = ?
  `).run(key.trim());

  if (result.changes === 0) {
    return res.status(404).json({
      success: false,
      message: "License not found"
    });
  }

  res.json({
    success: true,
    message: "License revoked"
  });
});

// PANEL: VERIFY LICENSE
app.post("/verify", (req, res) => {
  const { key, deviceId } = req.body;

  if (
    typeof key !== "string" ||
    typeof deviceId !== "string" ||
    !key.trim() ||
    !deviceId.trim() ||
    key.length > 100 ||
    deviceId.length > 200
  ) {
    return res.status(400).json({
      success: false,
      message: "Key and device ID required"
    });
  }

  const cleanKey = key.trim().toUpperCase();
  const cleanDevice = deviceId.trim();

  const license = db.prepare(`
    SELECT * FROM licenses WHERE key = ?
  `).get(cleanKey);

  if (!license || !license.active) {
    return res.status(403).json({
      success: false,
      message: "Invalid license key"
    });
  }

  if (Date.now() > license.expires_at) {
    return res.status(403).json({
      success: false,
      message: "License expired"
    });
  }

  if (
    license.device_id &&
    license.device_id !== cleanDevice
  ) {
    return res.status(403).json({
      success: false,
      message: "License already activated on another device"
    });
  }

  const activation = db.prepare(`
    UPDATE licenses
    SET device_id = ?
    WHERE key = ?
      AND active = 1
      AND (device_id IS NULL OR device_id = ?)
      AND expires_at > ?
  `).run(cleanDevice, cleanKey, cleanDevice, Date.now());

  if (activation.changes !== 1) {
    return res.status(403).json({
      success: false,
      message: "License activation failed"
    });
  }

  res.json({
    success: true,
    message: "License verified",
    expiresAt: license.expires_at
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("RYXX License API running on port " + PORT);
});
        
      


  
