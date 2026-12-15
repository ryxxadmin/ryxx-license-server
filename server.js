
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
    .all().some(c => c.name === column);
}

function addColumn(table, column, definition) {
  if (!hasColumn(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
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

/* MIGRATE OLD DEVICE IDS */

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
      db.prepare(`
        INSERT OR IGNORE INTO license_devices
        (license_key, device_id, activated_at)
        VALUES (?, ?, ?)
      `).run(item.key, item.device_id, item.created_at || Date.now());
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
  if (expiresAt === null || expiresAt === undefined) return false;
  return now() >= expiresAt + pausedTotal;
}

function remainingTime(license) {
  if (license.expires_at === null) return null;

  let pausedTotal = license.paused_total_ms || 0;

  if (license.paused_at) {
    pausedTotal += now() - license.paused_at;
  }

  return Math.max(0, license.expires_at + pausedTotal - now());
}

function getInput(req, name) {
  return String(req.body[name] || "").trim();
}

function requireAdmin(req, res, next) {
  const supplied = req.get("x-admin-secret") || "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(ADMIN_SECRET);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized"
    });
  }

  next();
}

function insertDevice(key, deviceId, timestamp) {
  db.prepare(`
    INSERT INTO license_devices
    (license_key, device_id, activated_at)
    VALUES (?, ?, ?)
  `).run(key, deviceId, timestamp);
}

function responseError(res, status, message) {
  return res.status(status).json({
    success: false,
    ok: false,
    valid: false,
    message
  });
}

/* HEALTH */

app.get("/health", (req, res) => {
  res.json({
    success: true,
    server: "RYXX LICENSE SERVER",
    status: "ONLINE"
  });
});

/* WEB LAUNCHER FILES */

const publicDirectory = path.join(__dirname, "public");

app.use("/launcher", express.static(publicDirectory, {
  index: "index.html",
  dotfiles: "deny"
}));

app.get("/launcher", (req, res) => {
  res.redirect("/launcher/");
});

/* OWNER DASHBOARD */

app.get("/", (req, res) => {
  res.type("html").send(`<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RYXX OWNER</title>
<style>
body{margin:0;background:#0c1016;color:#eaf2f5;font-family:Arial}
header{padding:20px;background:#17212b}
h1{color:#68dccf}
main{padding:15px;max-width:900px;margin:auto}
.card{background:#17212b;border:1px solid #29414a;border-radius:12px;padding:15px;margin:12px 0}
input,select,button{box-sizing:border-box;width:100%;padding:12px;margin:6px 0;border-radius:8px;border:1px solid #40515c;background:#0c1016;color:white}
button{background:#68dccf;color:#071114;font-weight:bold}
.item{border-top:1px solid #40515c;padding:12px 0;overflow-wrap:anywhere}
.muted{color:#aab4bc;font-size:12px}
a{color:#68dccf}
</style>
</head>
<body>
<header><h1>RYXX OWNER</h1>ULTIMATE LICENSE CONTROL CENTER</header>
<main>
<div class="card">
<h3>Owner Login</h3>
<input id="secret" type="password" placeholder="Admin secret">
<button onclick="login()">CONNECT</button>
<div id="message" class="muted"></div>
</div>
<div id="panel" style="display:none">
<div class="card">
<h3>Generate License</h3>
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
<button onclick="loadAll()">REFRESH</button>
<div id="licenses"></div>
</div>
<div class="card">
<h3>Registered Users / HWID</h3>
<div id="users"></div>
</div>
<div class="card"><a href="/launcher/">OPEN WEB LAUNCHER</a></div>
</div>
</main>
<script>
let secret="";
const el=id=>document.getElementById(id);

async function api(url,method="GET",body=null){
 const options={method,headers:{
  "Content-Type":"application/json",
  "x-admin-secret":secret
 }};
 if(body)options.body=JSON.stringify(body);
 const r=await fetch(url,options);
 const d=await r.json();
 if(!r.ok)throw Error(d.message||"Request failed");
 return d;
}

async function login(){
 secret=el("secret").value;
 try{
  await api("/admin/licenses");
  el("panel").style.display="block";
  el("message").textContent="Connected";
  await loadAll();
 }catch(e){el("message").textContent=e.message;}
}

async function createKey(){
 try{
  const d=await api("/admin/create","POST",{
   days:Number(el("days").value),
   maxDevices:Number(el("maxDevices").value)
  });
  el("newKey").textContent="NEW KEY: "+d.key;
  await loadAll();
 }catch(e){alert(e.message);}
}

async function loadAll(){
 try{
  const d=await api("/admin/licenses");
  const u=await api("/admin/users");

  el("licenses").innerHTML=d.licenses.map(x=>
   '<div class="item"><b>'+safe(x.key)+'</b>'+
   '<p class="muted">Status: '+safe(x.status)+'</p>'+
   '<p class="muted">Devices: '+x.deviceCount+'/'+
   (x.maxDevices===0?"Unlimited":x.maxDevices)+'</p>'+
   '<button onclick="action(\\'pause\\',\\''+
   encodeURIComponent(x.key)+'\\')">PAUSE</button>'+
   '<button onclick="action(\\'resume\\',\\''+
   encodeURIComponent(x.key)+'\\')">RESUME</button>'+
   '<button onclick="action(\\'revoke\\',\\''+
   encodeURIComponent(x.key)+'\\')">REVOKE</button></div>'
  ).join("");

  el("users").innerHTML=u.map(x=>
   '<div class="item"><b>'+safe(x.username||"Unknown")+'</b>'+
   '<p class="muted">Key: '+safe(x.key)+'</p>'+
   '<p class="muted">HWID: '+safe(x.deviceId)+'</p>'+
   '<p class="muted">Status: '+safe(x.status)+'</p>'+
   '<button onclick="removeDevice(\\''+
   encodeURIComponent(x.key)+'\\',\\''+
   encodeURIComponent(x.deviceId)+'\\')">REMOVE HWID</button></div>'
  ).join("");
 }catch(e){el("message").textContent=e.message;}
}

function safe(v){
 return String(v).replace(/[&<>"']/g,c=>({
 "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
 })[c]);
}

async function action(type,key){
 try{
  await api("/admin/"+type,"POST",{key:decodeURIComponent(key)});
  await loadAll();
 }catch(e){alert(e.message);}
}

async function removeDevice(key,deviceId){
 if(!confirm("Remove this HWID?"))return;
 try{
  await api("/admin/remove-device","POST",{
   key:decodeURIComponent(key),
   deviceId:decodeURIComponent(deviceId)
  });
  await loadAll();
 }catch(e){alert(e.message);}
}
</script>
</body>
</html>`);
});

/* ADMIN: LIST LICENSES */

app.get("/admin/licenses", requireAdmin, (req, res) => {
  const licenses = db.prepare(`
    SELECT * FROM licenses ORDER BY created_at DESC
  `).all();

  const getDevices = db.prepare(`
    SELECT device_id, activated_at, paused_at
    FROM license_devices WHERE license_key = ?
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
      status: !item.active ? "REVOKED" :
        item.paused_at ? "PAUSED" :
        expired ? "EXPIRED" : "ACTIVE",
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
    SELECT p.license_key, p.device_id, p.username, p.email,
      p.first_seen, p.last_seen, d.paused_at,
      l.active AS license_active, l.paused_at AS license_paused
    FROM user_profiles p
    LEFT JOIN license_devices d
      ON d.license_key=p.license_key AND d.device_id=p.device_id
    LEFT JOIN licenses l ON l.key=p.license_key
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
    status: !x.license_active ? "REVOKED" :
      x.license_paused ? "KEY PAUSED" :
      x.paused_at ? "DEVICE PAUSED" : "ACTIVE"
  })));
});

/* ADMIN: CREATE LICENSE */

app.post("/admin/create", requireAdmin, (req, res) => {
  const days = Number(req.body.days);
  const maxDevices = Number(req.body.maxDevices);

  if (!Number.isInteger(days) || days < 0 || days > 36500) {
    return res.status(400).json({
      success: false,
      message: "Invalid expiration days"
    });
  }

  if (!Number.isInteger(maxDevices) ||
      maxDevices < 0 || maxDevices > 10000) {
    return res.status(400).json({
      success: false,
      message: "Invalid device limit"
    });
  }

  let key;
  do {
    key = makeKey();
  } while (db.prepare("SELECT key FROM licenses WHERE key=?").get(key));

  const expiresAt = days === 0 ? null : now() + days * 86400000;

  db.prepare(`
    INSERT INTO licenses
    (key,expires_at,active,created_at,max_devices,paused_at,paused_total_ms)
    VALUES (?, ?, 1, ?, ?, NULL, 0)
  `).run(key, expiresAt, now(), maxDevices);

  res.json({success:true,key,expiresAt,maxDevices});
});

/* ADMIN: PAUSE LICENSE */

app.post("/admin/pause", requireAdmin, (req, res) => {
  const key = getInput(req, "key");

  const result = db.prepare(`
    UPDATE licenses SET paused_at=?
    WHERE key=? AND active=1 AND paused_at IS NULL
  `).run(now(), key);

  if (!result.changes) {
    return res.status(404).json({
      success:false,message:"Key not found or already paused"
    });
  }

  res.json({success:true,message:"License paused"});
});

/* ADMIN: RESUME LICENSE */

app.post("/admin/resume", requireAdmin, (req, res) => {
  const key = getInput(req, "key");
  const license = db.prepare("SELECT * FROM licenses WHERE key=?").get(key);

  if (!license || !license.paused_at || !license.active) {
    return res.status(404).json({
      success:false,message:"Paused license not found"
    });
  }

  db.prepare(`
    UPDATE licenses
    SET paused_total_ms=paused_total_ms+?, paused_at=NULL
    WHERE key=?
  `).run(now()-license.paused_at,key);

  res.json({success:true,message:"License resumed"});
});

/* ADMIN: REVOKE */

app.post("/admin/revoke", requireAdmin, (req, res) => {
  const key = getInput(req, "key");
  const result = db.prepare(`
    UPDATE licenses SET active=0,paused_at=NULL WHERE key=?
  `).run(key);

  if (!result.changes) {
    return res.status(404).json({
      success:false,message:"Key not found"
    });
  }

  res.json({success:true,message:"Key revoked"});
});

/* ADMIN: PAUSE DEVICE */

app.post("/admin/pause-device", requireAdmin, (req, res) => {
  const key = getInput(req,"key");
  const deviceId = getInput(req,"deviceId");

  const result = db.prepare(`
    UPDATE license_devices SET paused_at=?
    WHERE license_key=? AND device_id=? AND paused_at IS NULL
  `).run(now(),key,deviceId);

  if (!result.changes) {
    return res.status(404).json({
      success:false,message:"Device not found or already paused"
    });
  }

  res.json({success:true,message:"Device paused"});
});

/* ADMIN: RESUME DEVICE */

app.post("/admin/resume-device", requireAdmin, (req, res) => {
  const key = getInput(req,"key");
  const deviceId = getInput(req,"deviceId");

  const result = db.prepare(`
    UPDATE license_devices SET paused_at=NULL
    WHERE license_key=? AND device_id=? AND paused_at IS NOT NULL
  `).run(key,deviceId);

  if (!result.changes) {
    return res.status(404).json({
      success:false,message:"Paused device not found"
    });
  }

  res.json({success:true,message:"Device resumed"});
});

/* ADMIN: REMOVE DEVICE */

app.post("/admin/remove-device", requireAdmin, (req, res) => {
  const key = getInput(req,"key");
  const deviceId = getInput(req,"deviceId");

  if (!key || !deviceId) {
    return res.status(400).json({
      success:false,message:"Key and deviceId are required"
    });
  }

  const remove = db.transaction(() => {
    db.prepare(`
      DELETE FROM license_devices
      WHERE license_key=? AND device_id=?
    `).run(key,deviceId);

    db.prepare(`
      DELETE FROM user_profiles
      WHERE license_key=? AND device_id=?
    `).run(key,deviceId);

    if (hasColumn("licenses","device_id")) {
      db.prepare(`
        UPDATE licenses SET device_id=NULL
        WHERE key=? AND device_id=?
      `).run(key,deviceId);
    }
  });

  remove();
  res.json({success:true,message:"Device removed"});
});

/* CLIENT LICENSE VERIFICATION
   Both endpoints use the SAME license database.
   /verify is for the existing web launcher.
   /api/validate is a compatibility alias for a PC client.
*/

function verifyLicense(req, res) {
  const key = String(req.body.key || "").trim();

  const deviceId = String(
    req.body.hwid ||
    req.body.device ||
    req.body.deviceId ||
    req.body.device_id ||
    ""
  ).trim();

  const username = String(req.body.username || "")
    .trim().slice(0,80);

  const email = String(req.body.email || "")
    .trim().slice(0,120);

  if (!key || !deviceId) {
    return responseError(res,400,"Key and HWID/device are required");
  }

  if (key.length > 100 || deviceId.length > 200) {
    return responseError(res,400,"Invalid input");
  }

  const license = db.prepare(
    "SELECT * FROM licenses WHERE key=?"
  ).get(key);

  if (!license || !license.active) {
    return responseError(res,403,"Invalid or revoked license");
  }

  if (license.paused_at) {
    return responseError(res,403,"License is paused");
  }

  if (isExpired(
    license.expires_at,
    license.paused_total_ms || 0
  )) {
    return responseError(res,403,"License expired");
  }

  const device = db.prepare(`
    SELECT * FROM license_devices
    WHERE license_key=? AND device_id=?
  `).get(key,deviceId);

  if (device && device.paused_at) {
    return responseError(res,403,"This device is paused");
  }

  if (!device) {
    const count = db.prepare(`
      SELECT COUNT(*) AS total FROM license_devices
      WHERE license_key=?
    `).get(key).total;

    if (license.max_devices !== 0 &&
        count >= license.max_devices) {
      return responseError(res,403,"Maximum device limit reached");
    }

    try {
      insertDevice(key,deviceId,now());
    } catch (error) {
      console.error("Device registration error:",error);
      return responseError(res,500,"Device registration failed");
    }
  }

  const existingProfile = db.prepare(`
    SELECT first_seen FROM user_profiles
    WHERE license_key=? AND device_id=?
  `).get(key,deviceId);

  db.prepare(`
    INSERT INTO user_profiles
    (license_key,device_id,username,email,first_seen,last_seen)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(license_key,device_id)
    DO UPDATE SET
      username=excluded.username,
      email=excluded.email,
      last_seen=excluded.last_seen
  `).run(
    key,
    deviceId,
    username || null,
    email || null,
    existingProfile ? existingProfile.first_seen : now(),
    now()
  );

  return res.json({
    success:true,
    ok:true,
    valid:true,
    status:"valid",
    message:"License verified",
    key,
    username,
    hwid:deviceId,
    device:deviceId,
    expiresAt:license.expires_at,
    remainingMs:remainingTime(license),
    lifetime:license.expires_at === null
  });
}

app.post("/verify", verifyLicense);
app.post("/api/validate", verifyLicense);

/* NOT FOUND */

app.use((req,res) => {
  res.status(404).json({
    success:false,
    ok:false,
    valid:false,
    message:"Endpoint not found"
  });
});

/* ERROR HANDLER */

app.use((err,req,res,next) => {
  console.error("Server error:",err);

  res.status(500).json({
    success:false,
    ok:false,
    valid:false,
    message:"Internal server error"
  });
});

/* START */

app.listen(PORT,() => {
  console.log("RYXX LICENSE SERVER running on port "+PORT);
  console.log("RYXX WEB LAUNCHER: /launcher/");
  console.log("PC compatibility endpoint: /api/validate");
});
