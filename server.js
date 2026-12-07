
const express = require("express");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const app = express();
app.use(express.json({ limit: "10kb" }));

const PORT = process.env.PORT || 3000;
const ADMIN_SECRET = process.env.ADMIN_SECRET;
const DB_PATH = process.env.DB_PATH || "./ryxx.sqlite3";

if (!ADMIN_SECRET) {
    throw new Error("ADMIN_SECRET is required");
}

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS licenses (
    key TEXT PRIMARY KEY,
    device_id TEXT,
    expires_at INTEGER,
    active INTEGER DEFAULT 1,
    created_at INTEGER NOT NULL
)
`);

app.get("/", (req, res) => {
    res.send("RYXX License Server is running!");
});

app.get("/health", (req, res) => {
    res.json({ success: true, message: "RYXX API online" });
});

function adminAuth(req, res, next) {
    if (req.headers.authorization !== ADMIN_SECRET) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized admin"
        });
    }
    next();
}

// OWNER DASHBOARD
app.get("/admin", (req, res) => {
    res.type("html").send(`
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RYXX Owner Dashboard</title>
<style>
body {
    background:#101014;
    color:white;
    font-family:Arial;
    padding:20px;
}
.card {
    background:#1c1c24;
    padding:18px;
    border-radius:12px;
    margin-bottom:15px;
}
input,select,button {
    padding:12px;
    margin:6px 0;
    width:100%;
    box-sizing:border-box;
    border-radius:7px;
    border:none;
}
button {
    background:#9b55ff;
    color:white;
    font-weight:bold;
}
table {
    width:100%;
    border-collapse:collapse;
    font-size:12px;
}
td,th {
    border-bottom:1px solid #444;
    padding:9px 4px;
    text-align:left;
    overflow-wrap:anywhere;
}
.revoke { background:#d83232; }
#dashboard { display:none; }
</style>
</head>
<body>

<h2>RYXX OWNER DASHBOARD</h2>
<p>License Management System</p>

<div class="card" id="login">
<h3>Owner Login</h3>
<input id="password" type="password" placeholder="ADMIN_SECRET">
<button onclick="login()">LOGIN</button>
<p id="message"></p>
</div>

<div id="dashboard">

<div class="card">
<h3>Generate License</h3>
<select id="days">
<option value="1">1 Day</option>
<option value="7">7 Days</option>
<option value="30" selected>30 Days</option>
<option value="365">365 Days</option>
<option value="0">Lifetime</option>
</select>
<button onclick="createLicense()">GENERATE KEY</button>
<p id="generated"></p>
</div>

<div class="card">
<h3>License Keys</h3>
<button onclick="loadLicenses()">REFRESH</button>
<div style="overflow-x:auto">
<table>
<thead>
<tr>
<th>KEY</th>
<th>STATUS</th>
<th>EXPIRY</th>
<th>ACTION</th>
</tr>
</thead>
<tbody id="licenses"></tbody>
</table>
</div>
</div>

</div>

<script>
let secret = "";

async function api(url, options = {}) {
    options.headers = {
        ...options.headers,
        "Content-Type": "application/json",
        "Authorization": secret
    };

    const response = await fetch(url, options);
    const data = await response.json();

    if (!response.ok) throw new Error(data.message || "Request failed");
    return data;
}

async function login() {
    secret = document.getElementById("password").value;

    try {
        await api("/admin/licenses");
        document.getElementById("login").style.display = "none";
        document.getElementById("dashboard").style.display = "block";
        loadLicenses();
    } catch (e) {
        document.getElementById("message").textContent = e.message;
        secret = "";
    }
}

async function createLicense() {
    try {
        const days = Number(document.getElementById("days").value);

        const data = await api("/admin/create", {
            method: "POST",
            body: JSON.stringify({days})
        });

        document.getElementById("generated").textContent =
            "NEW KEY: " + data.key;

        await loadLicenses();
    } catch (e) {
        alert(e.message);
    }
}

async function loadLicenses() {
    try {
        const data = await api("/admin/licenses");
        const tbody = document.getElementById("licenses");
        tbody.replaceChildren();

        data.licenses.forEach(item => {
            const row = document.createElement("tr");

            const key = document.createElement("td");
            key.textContent = item.key;

            const status = document.createElement("td");
            status.textContent = item.status;

            const expiry = document.createElement("td");
            expiry.textContent = item.expiresAt
                ? new Date(item.expiresAt).toLocaleString()
                : "Lifetime";

            const action = document.createElement("td");
            const button = document.createElement("button");

            button.textContent = "REVOKE";
            button.className = "revoke";
            button.disabled = !item.active;
            button.onclick = () => revokeLicense(item.key);

            action.appendChild(button);
            row.append(key, status, expiry, action);
            tbody.appendChild(row);
        });
    } catch (e) {
        alert(e.message);
    }
}

async function revokeLicense(key) {
    if (!confirm("Revoke this license?")) return;

    try {
        await api("/admin/revoke", {
            method: "POST",
            body: JSON.stringify({key})
        });
        await loadLicenses();
    } catch (e) {
        alert(e.message);
    }
}
</script>
</body>
</html>
    `);
});

// ADMIN LIST
app.get("/admin/licenses", adminAuth, (req, res) => {
    const rows = db.prepare(
        "SELECT * FROM licenses ORDER BY created_at DESC"
    ).all();

    const licenses = rows.map(item => {
        const expired = item.expires_at !== null &&
            Date.now() >= item.expires_at;

        return {
            key: item.key,
            active: Boolean(item.active) && !expired,
            status: !item.active ? "REVOKED" :
                expired ? "EXPIRED" : "ACTIVE",
            expiresAt: item.expires_at,
            createdAt: item.created_at
        };
    });

    res.json({ success: true, licenses });
});

// ADMIN CREATE
app.post("/admin/create", adminAuth, (req, res) => {
    const days = Number(req.body.days);

    if (!Number.isInteger(days) || days < 0 || days > 3650) {
        return res.status(400).json({
            success: false,
            message: "Invalid license duration"
        });
    }

    const key = "RYXX-" +
        crypto.randomBytes(12).toString("hex").toUpperCase();

    const expiresAt = days === 0
        ? null
        : Date.now() + days * 86400000;

    db.prepare(`
        INSERT INTO licenses
        (key, device_id, expires_at, active, created_at)
        VALUES (?, NULL, ?, 1, ?)
    `).run(key, expiresAt, Date.now());

    res.json({ success: true, key, expiresAt });
});

// ADMIN REVOKE
app.post("/admin/revoke", adminAuth, (req, res) => {
    const key = req.body.key;

    if (typeof key !== "string" || !key.trim()) {
        return res.status(400).json({
            success: false,
            message: "License key required"
        });
    }

    const result = db.prepare(
        "UPDATE licenses SET active = 0 WHERE key = ?"
    ).run(key.trim());

    if (!result.changes) {
        return res.status(404).json({
            success: false,
            message: "License not found"
        });
    }

    res.json({ success: true, message: "License revoked" });
});

// VERIFY LICENSE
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

    const license = db.prepare(
        "SELECT * FROM licenses WHERE key = ?"
    ).get(key.trim());

    if (!license || !license.active) {
        return res.status(403).json({
            success: false,
            message: "Invalid or revoked license"
        });
    }

    if (license.expires_at !== null &&
        Date.now() >= license.expires_at) {
        return res.status(403).json({
            success: false,
            message: "License expired"
        });
    }

    if (license.device_id &&
        license.device_id !== deviceId.trim()) {
        return res.status(403).json({
            success: false,
            message: "License already activated on another device"
        });
    }

    if (!license.device_id) {
        db.prepare(
            "UPDATE licenses SET device_id = ? WHERE key = ?"
        ).run(deviceId.trim(), key.trim());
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
         
