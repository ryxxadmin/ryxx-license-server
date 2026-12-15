
"use strict";

const express = require("express");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const path = require("path");

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));

const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET;
const DB_PATH = process.env.DB_PATH || "./ryxx.sqlite3";

if (!ADMIN_SECRET) {
  throw new Error("ADMIN_SECRET environment variable is required");
}

/* DATABASE */

const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`)
    .all()
    .some(c => c.name === column);
}

function addColumn(table, column, definition) {
  if (!hasColumn(table, column)) {
    db.exec(
      `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`
    );
  }
}

/* TABLES */

db.exec(`
CREATE TABLE IF NOT EXISTS licenses (
  key TEXT PRIMARY KEY,
  device_id TEXT,
  expires_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS license_devices (
  license_key TEXT NOT NULL,
  device_id TEXT NOT NULL,
  activated_at INTEGER,
  paused_at INTEGER,
  PRIMARY KEY (license_key, device_id),
  FOREIGN KEY (license_key)
    REFERENCES licenses(key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_profiles (
  license_key TEXT NOT NULL,
  device_id TEXT NOT NULL,
  username TEXT,
  email TEXT,
  first_seen INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (license_key, device_id)
);
`);

/* MIGRATIONS */

addColumn("licenses", "max_devices", "INTEGER NOT NULL DEFAULT 1");
addColumn("licenses", "paused_at", "INTEGER");
addColumn("licenses", "paused_total_ms", "INTEGER NOT NULL DEFAULT 0");

addColumn("license_devices", "activated_at", "INTEGER");
addColumn("license_devices", "paused_at", "INTEGER");

addColumn("user_profiles", "username", "TEXT");
addColumn("user_profiles", "email", "TEXT");
addColumn("user_profiles", "first_seen", "INTEGER NOT NULL DEFAULT 0");
addColumn("user_profiles", "last_seen", "INTEGER NOT NULL DEFAULT 0");

if (hasColumn("license_devices", "created_at")) {
  db.exec(`
    UPDATE license_devices
    SET activated_at = COALESCE(activated_at, created_at)
  `);
}

if (hasColumn("licenses", "device_id")) {
  const oldDevices = db.prepare(`
    SELECT key, device_id, created_at
    FROM licenses
    WHERE device_id IS NOT NULL AND device_id != ''
  `).all();

  const migrate = db.transaction(() => {
    for (const item of oldDevices) {
      const columns = [
        "license_key",
        "device_id",
        "activated_at"
      ];

      const values = ["?", "?", "?"];

      const params = [
        item.key,
        item.device_id,
        item.created_at || Date.now()
      ];

      if (hasColumn("license_devices", "created_at")) {
        columns.push("created_at");
        values.push("?");
        params.push(item.created_at || Date.now());
      }

      db.prepare(`
        INSERT OR IGNORE INTO license_devices
        (${columns.join(",")})
        VALUES (${values.join(",")})
      `).run(...params);
    }
  });

  migrate();
}

/* HELPERS */

function now() {
  return Date.now();
}

function makeKey() {
  return "RYXX-" +
    crypto.randomBytes(3).toString("hex").toUpperCase() + "-" +
    crypto.randomBytes(3).toString("hex").toUpperCase() + "-" +
    crypto.randomBytes(3).toString("hex").toUpperCase();
}

function isExpired(expiresAt, pausedTotal = 0) {
  if (expiresAt === null || expiresAt === undefined) {
    return false;
  }

  return now() >= expiresAt + pausedTotal;
}

function remainingTime(license) {
  if (license.expires_at === null) return null;

  let pausedTotal = license.paused_total_ms || 0;

  if (license.paused_at) {
    pausedTotal += now() - license.paused_at;
  }

  return Math.max(
    0,
    license.expires_at + pausedTotal - now()
  );
}

function requireAdmin(req, res, next) {
  const supplied = req.get("x-admin-secret") || "";

  const a = Buffer.from(supplied);
  const b = Buffer.from(ADMIN_SECRET);

  if (
    a.length !== b.length ||
    !crypto.timingSafeEqual(a, b)
  ) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized"
    });
  }

  next();
}

function insertDevice(key, deviceId, timestamp) {
  const columns = [
    "license_key",
    "device_id",
    "activated_at"
  ];

  const values = ["?", "?", "?"];

  const params = [key, deviceId, timestamp];

  if (hasColumn("license_devices", "created_at")) {
    columns.push("created_at");
    values.push("?");
    params.push(timestamp);
  }

  db.prepare(`
    INSERT INTO license_devices
    (${columns.join(",")})
    VALUES (${values.join(",")})
  `).run(...params);
}

function getInput(req, name) {
  return String(req.body[name] || "").trim();
}

/* HEALTH */

app.get("/health", (req, res) => {
  res.json({
    success: true,
    server: "RYXX LICENSE SERVER",
    status: "ONLINE"
  });
});

/* LAUNCHER FILES */

const publicDirectory = path.join(__dirname, "public");

app.use(
  "/launcher",
  express.static(publicDirectory, {
    index: "index.html",
    dotfiles: "deny"
  })
);

app.get("/launcher", (req, res) => {
  res.redirect("/launcher/");
});

/* OWNER DASHBOARD */

app.get("/", (req, res) => {
  res.type("html").send(`
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RYXX OWNER</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0c1016;color:#eaf2f5;font-family:Arial}
header{padding:20px;background:#17212b;border-bottom:1px solid #29414a}
h1{margin:0;color:#68dccf}
main{padding:15px;max-width:1100px;margin:auto}
.card{background:#17212b;border:1px solid #29414a;border-radius:12px;padding:15px;margin:12px 0}
input,select,button{width:100%;padding:12px;margin:6px 0;border-radius:8px;border:1px solid #40515c;background:#0c1016;color:white}
button{background:#68dccf;color:#071114;font-weight:bold;border:0}
button.danger{background:#a83245;color:white}
button.secondary{background:#40515c;color:white}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.stat{background:#0c1016;padding:12px;border-radius:8px}
.stat b{display:block;font-size:23px;color:#68dccf}
.item{border-top:1px solid #40515c;padding:12px 0;overflow-wrap:anywhere}
.actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.actions button{font-size:12px}
.muted{color:#aab4bc;font-size:12px}
</style>
</head>
<body>
<header>
<h1>RYXX OWNER</h1>
<small>ULTIMATE LICENSE CONTROL CENTER</small>
</header>
<main>

<div class="card">
<h3>Owner Login</h3>
<input id="secret" type="password" placeholder="Admin secret">
<button onclick="login()">CONNECT</button>
<div id="message" class="muted"></div>
</div>

<div id="panel" style="display:none">

<div class="card">
<h3>License Overview</h3>
<div class="grid">
<div class="stat"><b id="total">0</b>Total Keys</div>
<div class="stat"><b id="active">0</b>Active Keys</div>
<div class="stat"><b id="paused">0</b>Paused Keys</div>
<div class="stat"><b id="users">0</b>Registered Devices</div>
</div>
</div>

<div class="card">
<h3>Create License</h3>
<input id="days" type="number" min="0" value="30">
<select id="maxDevices">
<option value="1">1 PC</option>
<option value="2">2 PCs</option>
<option value="5">5 PCs</option>
<option value="10">10 PCs</option>
<option value="20">20 PCs</option>
<option value="50">50 PCs</option>
<option value="0">Unlimited PCs</option>
</select>
<button onclick="createKey()">GENERATE KEY</button>
<div id="newKey"></div>
</div>

<div class="card">
<h3>License Keys</h3>
<button class="secondary" onclick="loadAll()">REFRESH DATA</button>
<div id="licenses"></div>
</div>

<div class="card">
<h3>Registered Users / HWID</h3>
<div id="userList"></div>
</div>

<div class="card">
<h3>PC Web Launcher</h3>
<a href="/launcher/" style="color:#68dccf">OPEN RYXX LAUNCHER</a>
</div>

</div>
</main>

<script>
let secret = "";

function el(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    "&":"&amp;",
    "<":"&lt;",
    ">":"&gt;",
    '"':"&quot;",
    "'":"&#39;"
  })[c]);
}

async function api(path, method="GET", body=null) {
  const options = {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-admin-secret": secret
    }
  };

  if (body) options.body = JSON.stringify(body);

  const response = await fetch(path, options);
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.message || "Request failed");
  }

  return data;
}

async function login() {
  secret = el("secret").value;

  try {
    await api("/admin/licenses");
    el("panel").style.display = "block";
    el("message").textContent = "Connected";
    await loadAll();
  } catch (e) {
    el("message").textContent = e.message;
  }
}

async function loadAll() {
  try {
    const data = await api("/admin/licenses");
    const users = await api("/admin/users");

    el("total").textContent = data.total;
    el("active").textContent = data.active;
    el("paused").textContent = data.paused;
    el("users").textContent = users.length;

    el("licenses").innerHTML = data.licenses.map(x => {
      const key = escapeHtml(x.key);

      return \`
        <div class="item">
          <b>\${key}</b>
          <div class="muted">Status: \${escapeHtml(x.status)}</div>
          <div class="muted">
            Expires: \${x.expiresAt
              ? new Date(x.expiresAt).toLocaleString()
              : "LIFETIME"}
          </div>
          <div class="muted">
            Devices: \${x.deviceCount}/\${x.maxDevices === 0
              ? "Unlimited" : x.maxDevices}
          </div>
          <div class="actions">
            <button onclick="keyAction('\${key}','\${x.paused ? 'resume' : 'pause'}')">
              \${x.paused ? "RESUME" : "PAUSE"}
            </button>
            <button class="danger" onclick="keyAction('\${key}','revoke')">
              REVOKE
            </button>
          </div>
        </div>
      \`;
    }).join("");

    el("userList").innerHTML = users.map(x => {
      const key = escapeHtml(x.key);
      const device = escapeHtml(x.deviceId);

      return \`
        <div class="item">
          <b>\${escapeHtml(x.username || "Unknown user")}</b>
          <div class="muted">Key: \${key}</div>
          <div class="muted">HWID: \${device}</div>
          <div class="muted">Status: \${escapeHtml(x.status)}</div>
          <div class="muted">
            Last seen: \${x.lastSeen
              ? new Date(x.lastSeen).toLocaleString()
              : "Unknown"}
          </div>
          <div class="actions">
            <button onclick="deviceAction('\${encodeURIComponent(x.key)}','\${encodeURIComponent(x.deviceId)}','\${x.paused ? 'resume' : 'pause'}')">
              \${x.paused ? "RESUME HWID" : "PAUSE HWID"}
            </button>
            <button class="danger" onclick="removeDevice('\${encodeURIComponent(x.key)}','\${encodeURIComponent(x.deviceId)}')">
              REMOVE HWID
            </button>
          </div>
        </div>
      \`;
    }).join("");

  } catch (e) {
    el("message").textContent = e.message;
  }
}

async function createKey() {
  try {
    const result = await api("/admin/create", "POST", {
      days: Number(el("days").value),
      maxDevices: Number(el("maxDevices").value)
    });

    el("newKey").textContent = "NEW KEY: " + result.key;
    await loadAll();
  } catch (e) {
    alert(e.message);
  }
}

async function keyAction(key, action) {
  if (!confirm(action.toUpperCase() + " " + key + "?")) return;

  try {
    await api("/admin/" + action, "POST", {key});
    await loadAll();
  } catch (e) {
    alert(e.message);
  }
}

async function deviceAction(key, deviceId, action) {
  try {
    await api("/admin/" + action + "-device", "POST", {
      key: decodeURIComponent(key),
      deviceId: decodeURIComponent(deviceId)
    });
    await loadAll();
  } catch (e) {
    alert(e.message);
  }
}

async function removeDevice(key, deviceId) {
  if (!confirm("Remove this HWID?")) return;

  try {
    await api("/admin/remove-device", "POST", {
      key: decodeURIComponent(key),
      deviceId: decodeURIComponent(deviceId)
    });
    await loadAll();
  } catch (e) {
    alert(e.message);
  }
}
</script>
</body>
</html>
  `);
});

/* ADMIN: LIST LICENSES */

app.get("/admin/licenses", requireAdmin, (req, res) => {
  const licenses = db.prepare(`
    SELECT * FROM licenses ORDER BY created_at DESC
  `).all();

  const getDevices = db.prepare(`
    SELECT device_id, activated_at, paused_at
    FROM license_devices
    WHERE license_key = ?
  `);

  const result = licenses.map(item => {
    const devices = getDevices.all(item.key);

    const expired = isExpired(
      item.expires_at,
      item.paused_total_ms || 0
    );

    return {
      key: item.key,
      active: !!item.active,
      paused: !!item.paused_at,
      status: !item.active
        ? "REVOKED"
        : item.paused_at
          ? "PAUSED"
          : expired
            ? "EXPIRED"
            : "ACTIVE",
      expiresAt: item.expires_at,
      maxDevices: item.max_devices,
      deviceCount: devices.length,
      devices: devices.map(d => ({
        deviceId: d.device_id,
        activatedAt: d.activated_at,
        paused: !!d.paused_at
      }))
    };
  });

  res.json({
    success: true,
    total: result.length,
    active: result.filter(x => x.status === "ACTIVE").length,
    paused: result.filter(x => x.status === "PAUSED").length,
    licenses: result
  });
});

/* ADMIN: LIST USERS */

app.get("/admin/users", requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT
      p.license_key,
      p.device_id,
      p.username,
      p.email,
      p.first_seen,
      p.last_seen,
      d.paused_at,
      l.active AS license_active,
      l.paused_at AS license_paused
    FROM user_profiles p
    LEFT JOIN license_devices d
      ON d.license_key = p.license_key
      AND d.device_id = p.device_id
    LEFT JOIN licenses l
      ON l.key = p.license_key
    ORDER BY p.last_seen DESC
  `).all();

  res.json(users.map(x => ({
    key: x.license_key,
    deviceId: x.device_id,
    username: x.username,
    email: x.email,
    firstSeen: x.first_seen,
    lastSeen: x.last_seen,
    paused: !!x.paused_at,
    status: !x.license_active
      ? "REVOKED"
      : x.license_paused
        ? "KEY PAUSED"
        : x.paused_at
          ? "DEVICE PAUSED"
          : "ACTIVE"
  })));
});

/* ADMIN: CREATE KEY */

app.post("/admin/create", requireAdmin, (req, res) => {
  const days = Number(req.body.days);
  const maxDevices = Number(req.body.maxDevices);

  if (!Number.isInteger(days) || days < 0 || days > 36500) {
    return res.status(400).json({
      success: false,
      message: "Invalid expiration days"
    });
  }

  if (
    !Number.isInteger(maxDevices) ||
    maxDevices < 0 ||
    maxDevices > 10000
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid device limit"
    });
  }

  let key;

  do {
    key = makeKey();
  } while (
    db.prepare("SELECT key FROM licenses WHERE key = ?").get(key)
  );

  const expiresAt = days === 0
    ? null
    : now() + days * 86400000;

  db.prepare(`
    INSERT INTO licenses
      (key, expires_at, active, created_at, max_devices,
       paused_at, paused_total_ms)
    VALUES (?, ?, 1, ?, ?, NULL, 0)
  `).run(key, expiresAt, now(), maxDevices);

  res.json({
    success: true,
    key,
    expiresAt,
    maxDevices
  });
});

/* ADMIN: PAUSE KEY */

app.post("/admin/pause", requireAdmin, (req, res) => {
  const key = getInput(req, "key");

  const result = db.prepare(`
    UPDATE licenses
    SET paused_at = ?
    WHERE key = ? AND active = 1 AND paused_at IS NULL
  `).run(now(), key);

  if (!result.changes) {
    return res.status(404).json({
      success: false,
      message: "Key not found or already paused"
    });
  }

  res.json({
    success: true,
    message: "License paused"
  });
});

/* ADMIN: RESUME KEY */

app.post("/admin/resume", requireAdmin, (req, res) => {
  const key = getInput(req, "key");

  const license = db.prepare(`
    SELECT * FROM licenses WHERE key = ?
  `).get(key);

  if (!license || !license.paused_at || !license.active) {
    return res.status(404).json({
      success: false,
      message: "Paused license not found"
    });
  }

  const duration = now() - license.paused_at;

  db.prepare(`
    UPDATE licenses
    SET paused_total_ms = paused_total_ms + ?,
        paused_at = NULL
    WHERE key = ?
  `).run(duration, key);

  res.json({
    success: true,
    message: "License resumed"
  });
});

/* ADMIN: REVOKE KEY */

app.post("/admin/revoke", requireAdmin, (req, res) => {
  const key = getInput(req, "key");

  const result = db.prepare(`
    UPDATE licenses
    SET active = 0, paused_at = NULL
    WHERE key = ?
  `).run(key);

  if (!result.changes) {
    return res.status(404).json({
      success: false,
      message: "Key not found"
    });
  }

  res.json({
    success: true,
    message: "Key revoked"
  });
});

/* ADMIN: PAUSE DEVICE */

app.post("/admin/pause-device", requireAdmin, (req, res) => {
  const key = getInput(req, "key");
  const deviceId = getInput(req, "deviceId");

  const result = db.prepare(`
    UPDATE license_devices
    SET paused_at = ?
    WHERE license_key = ?
      AND device_id = ?
      AND paused_at IS NULL
  `).run(now(), key, deviceId);

  if (!result.changes) {
    return res.status(404).json({
      success: false,
      message: "Device not found or already paused"
    });
  }

  res.json({
    success: true,
    message: "Device paused"
  });
});

/* ADMIN: RESUME DEVICE */

app.post("/admin/resume-device", requireAdmin, (req, res) => {
  const key = getInput(req, "key");
  const deviceId = getInput(req, "deviceId");

  const result = db.prepare(`
    UPDATE license_devices
    SET paused_at = NULL
    WHERE license_key = ?
      AND device_id = ?
      AND paused_at IS NOT NULL
  `).run(key, deviceId);

  if (!result.changes) {
    return res.status(404).json({
      success: false,
      message: "Paused device not found"
    });
  }

  res.json({
    success: true,
    message: "Device resumed"
  });
});

/* ADMIN: REMOVE DEVICE */

app.post("/admin/remove-device", requireAdmin, (req, res) => {
  const key = getInput(req, "key");
  const deviceId = getInput(req, "deviceId");

  if (!key || !deviceId) {
    return res.status(400).json({
      success: false,
      message: "Key and deviceId are required"
    });
  }

  const remove = db.transaction(() => {
    db.prepare(`
      DELETE FROM license_devices
      WHERE license_key = ? AND device_id = ?
    `).run(key, deviceId);

    db.prepare(`
      DELETE FROM user_profiles
      WHERE license_key = ? AND device_id = ?
    `).run(key, deviceId);

    if (hasColumn("licenses", "device_id")) {
      db.prepare(`
        UPDATE licenses
        SET device_id = NULL
        WHERE key = ? AND device_id = ?
      `).run(key, deviceId);
    }
  });

  remove();

  res.json({
    success: true,
    message: "Device removed"
  });
});

/* CLIENT: VERIFY LICENSE */

app.post("/verify", (req, res) => {
  const key = String(req.body.key || "").trim();

  // Supports both old and new frontend field names.
  const deviceId = String(
    req.body.deviceId || req.body.device_id || ""
  ).trim();

  const username = String(req.body.username || "")
    .trim().slice(0, 80);

  const email = String(req.body.email || "")
    .trim().slice(0, 120);

  if (!key || !deviceId) {
    return res.status(400).json({
      success: false,
      ok: false,
      message: "Key and deviceId are required"
    });
  }

  if (key.length > 100 || deviceId.length > 200) {
    return res.status(400).json({
      success: false,
      ok: false,
      message: "Invalid input"
    });
  }

  const license = db.prepare(`
    SELECT * FROM licenses WHERE key = ?
  `).get(key);

  if (!license || !license.active) {
    return res.status(403).json({
      success: false,
      ok: false,
      message: "Invalid or revoked license"
    });
  }

  if (license.paused_at) {
    return res.status(403).json({
      success: false,
      ok: false,
      message: "License is paused"
    });
  }

  if (isExpired(
    license.expires_at,
    license.paused_total_ms || 0
  )) {
    return res.status(403).json({
      success: false,
      ok: false,
      message: "License expired"
    });
  }

  const device = db.prepare(`
    SELECT * FROM license_devices
    WHERE license_key = ? AND device_id = ?
  `).get(key, deviceId);

  if (device && device.paused_at) {
    return res.status(403).json({
      success: false,
      ok: false,
      message: "This device is paused"
    });
  }

  if (!device) {
    const count = db.prepare(`
      SELECT COUNT(*) AS total
      FROM license_devices
      WHERE license_key = ?
    `).get(key).total;

    if (
      license.max_devices !== 0 &&
      count >= license.max_devices
    ) {
      return res.status(403).json({
        success: false,
        ok: false,
        message: "Maximum device limit reached"
      });
    }

    try {
      insertDevice(key, deviceId, now());
    } catch (error) {
      console.error("Device registration error:", error);

      return res.status(500).json({
        success: false,
        ok: false,
        message: "Device registration failed"
      });
    }
  }

  const existingProfile = db.prepare(`
    SELECT first_seen FROM user_profiles
    WHERE license_key = ? AND device_id = ?
  `).get(key, deviceId);

  db.prepare(`
    INSERT INTO user_profiles
      (license_key, device_id, username, email, first_seen, last_seen)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(license_key, device_id)
    DO UPDATE SET
      username = excluded.username,
      email = excluded.email,
      last_seen = excluded.last_seen
  `).run(
    key,
    deviceId,
    username || null,
    email || null,
    existingProfile ? existingProfile.first_seen : now(),
    now()
  );

  res.json({
    success: true,
    ok: true,
    message: "License verified",
    key,
    username,
    expiresAt: license.expires_at,
    remainingMs: remainingTime(license),
    lifetime: license.expires_at === null
  });
});

/* NOT FOUND */

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint not found"
  });
});

/* ERROR HANDLER */

app.use((err, req, res, next) => {
  console.error("Server error:", err);

  res.status(500).json({
    success: false,
    message: "Internal server error"
  });
});

/* START SERVER */

app.listen(PORT, () => {
  console.log(
    "RYXX LICENSE SERVER running on port " + PORT
  );

  console.log(
    "RYXX WEB LAUNCHER: /launcher/"
  );
});
