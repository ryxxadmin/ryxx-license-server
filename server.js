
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
db.pragma("foreign_keys = ON");

// =====================================
// DATABASE SETUP
// =====================================

db.exec(`
CREATE TABLE IF NOT EXISTS licenses (
    key TEXT PRIMARY KEY,
    device_id TEXT,
    expires_at INTEGER,
    active INTEGER DEFAULT 1,
    created_at INTEGER NOT NULL
);
`);

const columns = db.prepare(
    "PRAGMA table_info(licenses)"
).all().map(c => c.name);

if (!columns.includes("max_devices")) {
    db.exec(`
        ALTER TABLE licenses
        ADD COLUMN max_devices INTEGER NOT NULL DEFAULT 1
    `);
}

db.exec(`
CREATE TABLE IF NOT EXISTS license_devices (
    license_key TEXT NOT NULL,
    device_id TEXT NOT NULL,
    activated_at INTEGER NOT NULL,
    PRIMARY KEY (license_key, device_id),
    FOREIGN KEY (license_key)
        REFERENCES licenses(key)
        ON DELETE CASCADE
);
`);

// Migrate existing activated devices.

db.exec(`
INSERT OR IGNORE INTO license_devices
(license_key, device_id, activated_at)
SELECT key, device_id, created_at
FROM licenses
WHERE device_id IS NOT NULL
AND device_id != '';
`);

// NEW: USER PROFILES

db.exec(`
CREATE TABLE IF NOT EXISTS user_profiles (
    license_key TEXT NOT NULL,
    device_id TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,

    PRIMARY KEY (license_key, device_id),

    FOREIGN KEY (license_key)
        REFERENCES licenses(key)
        ON DELETE CASCADE
);
`);

// =====================================
// HELPERS
// =====================================

function adminAuth(req, res, next) {
    if (req.headers.authorization !== ADMIN_SECRET) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized admin"
        });
    }

    next();
}

function getDeviceCount(key) {
    return db.prepare(`
        SELECT COUNT(*) AS total
        FROM license_devices
        WHERE license_key = ?
    `).get(key).total;
}

function getDevices(key) {
    return db.prepare(`
        SELECT device_id, activated_at
        FROM license_devices
        WHERE license_key = ?
        ORDER BY activated_at ASC
    `).all(key);
}

function validOptionalText(value, maxLength) {
    return value === undefined ||
        (
            typeof value === "string" &&
            value.length <= maxLength
        );
}

// =====================================
// PUBLIC ROUTES
// =====================================

app.get("/", (req, res) => {
    res.send("RYXX License Server is running!");
});

app.get("/health", (req, res) => {
    res.json({
        success: true,
        message: "RYXX API online"
    });
});

// =====================================
// OWNER DASHBOARD
// =====================================

app.get("/admin", (req, res) => {

    res.type("html").send(`
<!DOCTYPE html>
<html>
<head>

<meta name="viewport" content="width=device-width, initial-scale=1">

<title>RYXX OWNER DASHBOARD</title>

<style>

* {
    box-sizing: border-box;
}

body {
    background: #08080d;
    color: white;
    font-family: Arial, sans-serif;
    padding: 15px;
    margin: 0;
}

h2 {
    color: #f21d45;
    text-align: center;
    letter-spacing: 2px;
}

h3 {
    color: #ff3159;
}

.subtitle {
    text-align: center;
    color: #999;
    font-size: 12px;
    margin-bottom: 25px;
}

.card {
    background: #151018;
    border: 1px solid #591326;
    padding: 18px;
    border-radius: 13px;
    margin-bottom: 16px;
    box-shadow: 0 0 12px rgba(235,25,65,.08);
}

input, select, button {
    padding: 13px;
    margin: 6px 0;
    width: 100%;
    border-radius: 8px;
    box-sizing: border-box;
    font-size: 14px;
}

input, select {
    background: #09090e;
    color: white;
    border: 1px solid #592035;
}

button {
    background: #d91640;
    color: white;
    border: none;
    font-weight: bold;
    cursor: pointer;
}

button:disabled {
    opacity: .5;
}

button:active {
    opacity: .8;
}

.secondary {
    background: #29202a;
    border: 1px solid #6b263b;
}

.revoke {
    background: #741327;
}

.remove {
    background: #8b2636;
    font-size: 11px;
    padding: 8px;
}

table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    min-width: 570px;
}

td, th {
    border-bottom: 1px solid #40202c;
    padding: 11px 7px;
    text-align: left;
    overflow-wrap: anywhere;
}

th {
    color: #ff5978;
}

.small {
    color: #aaa;
    font-size: 11px;
}

.counter {
    color: #ff5475;
    font-weight: bold;
}

#dashboard {
    display: none;
}

#generated {
    color: #ff5475;
    overflow-wrap: anywhere;
    font-weight: bold;
}

.device-box {
    background: #0d0b11;
    border: 1px solid #512035;
    padding: 12px;
    border-radius: 9px;
    margin: 5px 0 12px;
}

.device-item {
    border-bottom: 1px solid #38202a;
    padding: 10px 0;
}

.footer {
    text-align: center;
    color: #a33b53;
    font-size: 11px;
    padding: 20px;
}

</style>
</head>

<body>

<h2>♛ RYXX OWNER</h2>

<p class="subtitle">
ULTIMATE LICENSE CONTROL CENTER
</p>

<div class="card" id="login">

    <h3>OWNER LOGIN</h3>

    <input
        id="password"
        type="password"
        placeholder="Enter ADMIN_SECRET"
    >

    <button onclick="login()">LOGIN</button>

    <p id="message" class="small"></p>

</div>

<div id="dashboard">

    <div class="card">

        <h3>GENERATE LICENSE</h3>

        <label class="small">LICENSE DURATION</label>

        <select id="days">

            <option value="1">1 Day</option>
            <option value="7">7 Days</option>
            <option value="30" selected>30 Days</option>
            <option value="365">365 Days</option>
            <option value="0">Lifetime</option>

        </select>

        <label class="small">
        MAXIMUM DEVICES PER KEY
        </label>

        <select id="maxDevices">

            <option value="1">1 Device</option>
            <option value="5">5 Devices</option>
            <option value="10">10 Devices</option>
            <option value="20">20 Devices</option>
            <option value="50">50 Devices</option>
            <option value="0">Unlimited Devices</option>

        </select>

        <button onclick="createLicense()">
            GENERATE KEY
        </button>

        <p id="generated"></p>

    </div>

    <div class="card">

        <h3>LICENSE MANAGEMENT</h3>

        <button onclick="loadLicenses()" class="secondary">
            REFRESH LICENSES
        </button>

        <div style="overflow-x:auto">

            <table>

                <thead>
                    <tr>
                        <th>KEY</th>
                        <th>STATUS</th>
                        <th>DEVICES</th>
                        <th>EXPIRY</th>
                        <th>ACTION</th>
                    </tr>
                </thead>

                <tbody id="licenses"></tbody>

            </table>

        </div>

    </div>

    <!-- NEW USERS SECTION -->

    <div class="card">

        <h3>USER MANAGEMENT</h3>

        <p class="small">
        USERS WHO HAVE ACTIVATED THEIR RYXX LICENSE
        </p>

        <button
            onclick="loadUsers()"
            class="secondary"
        >
            REFRESH USERS
        </button>

        <div style="overflow-x:auto">

            <table>

                <thead>
                    <tr>
                        <th>USERNAME</th>
                        <th>EMAIL</th>
                        <th>LICENSE KEY</th>
                        <th>DEVICE ID</th>
                        <th>FIRST SEEN</th>
                        <th>LAST SEEN</th>
                        <th>STATUS</th>
                    </tr>
                </thead>

                <tbody id="users"></tbody>

            </table>

        </div>

        <p class="small">
        Usernames and emails appear only when voluntarily
        provided by the user in the RYXX activation screen.
        Passwords are never collected.
        </p>

    </div>

</div>

<div class="footer">
RYXX PREMIUM • POWERED BY RYXX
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

    if (!response.ok) {
        throw new Error(data.message || "Request failed");
    }

    return data;
}

async function login() {

    secret = document.getElementById("password").value;

    try {

        await api("/admin/licenses");

        document.getElementById("login").style.display = "none";

        document.getElementById("dashboard").style.display = "block";

        await loadLicenses();
        await loadUsers();

    } catch (e) {

        document.getElementById("message").textContent = e.message;

        secret = "";
    }
}

async function createLicense() {

    try {

        const days = Number(
            document.getElementById("days").value
        );

        const maxDevices = Number(
            document.getElementById("maxDevices").value
        );

        const data = await api("/admin/create", {
            method: "POST",
            body: JSON.stringify({
                days,
                maxDevices
            })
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

            const devices = document.createElement("td");

            const limit = item.maxDevices === 0
                ? "Unlimited"
                : item.maxDevices;

            devices.textContent =
                item.deviceCount + " / " + limit;

            devices.className = "counter";

            const expiry = document.createElement("td");

            expiry.textContent = item.expiresAt
                ? new Date(item.expiresAt).toLocaleString()
                : "Lifetime";

            const action = document.createElement("td");

            const view = document.createElement("button");

            view.textContent = "DEVICES";
            view.className = "secondary";

            view.onclick = () => {
                deviceRow.hidden = !deviceRow.hidden;
            };

            action.appendChild(view);

            const revoke = document.createElement("button");

            revoke.textContent = "REVOKE";
            revoke.className = "revoke";
            revoke.disabled = !item.active;

            revoke.onclick = () => revokeLicense(item.key);

            action.appendChild(revoke);

            row.append(key, status, devices, expiry, action);

            tbody.appendChild(row);

            const deviceRow = document.createElement("tr");

            const deviceCell = document.createElement("td");

            deviceCell.colSpan = 5;

            const box = document.createElement("div");

            box.className = "device-box";

            const heading = document.createElement("h3");

            heading.textContent = "ACTIVATED DEVICES";

            box.appendChild(heading);

            if (item.devices.length === 0) {

                const empty = document.createElement("p");

                empty.textContent = "No devices activated yet.";
                empty.className = "small";

                box.appendChild(empty);

            } else {

                item.devices.forEach(device => {

                    const deviceItem = document.createElement("div");

                    deviceItem.className = "device-item";

                    const id = document.createElement("p");

                    id.textContent = "DEVICE: " + device.deviceId;

                    const date = document.createElement("p");

                    date.textContent =
                        "Activated: " +
                        new Date(device.activatedAt).toLocaleString();

                    date.className = "small";

                    const remove = document.createElement("button");

                    remove.textContent = "REMOVE DEVICE";
                    remove.className = "remove";

                    remove.onclick = () =>
                        removeDevice(item.key, device.deviceId);

                    deviceItem.append(id, date, remove);

                    box.appendChild(deviceItem);
                });
            }

            deviceCell.appendChild(box);
            deviceRow.appendChild(deviceCell);

            deviceRow.hidden = true;

            tbody.appendChild(deviceRow);

        });

    } catch (e) {

        alert(e.message);
    }
}

// NEW: LOAD USERS

async function loadUsers() {

    try {

        const data = await api("/admin/users");

        const tbody = document.getElementById("users");

        tbody.replaceChildren();

        if (data.users.length === 0) {

            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 7;
            cell.textContent = "No user profiles yet.";

            row.appendChild(cell);
            tbody.appendChild(row);

            return;
        }

        data.users.forEach(user => {

            const row = document.createElement("tr");

            function addCell(value) {

                const cell = document.createElement("td");

                cell.textContent = value || "Not provided";

                row.appendChild(cell);
            }

            addCell(user.username);
            addCell(user.email);
            addCell(user.licenseKey);
            addCell(user.deviceId);

            addCell(user.firstSeen
                ? new Date(user.firstSeen).toLocaleString()
                : "");

            addCell(user.lastSeen
                ? new Date(user.lastSeen).toLocaleString()
                : "");

            addCell(user.status);

            tbody.appendChild(row);
        });

    } catch (e) {

        alert(e.message);
    }
}

async function removeDevice(key, deviceId) {

    if (!confirm("Remove this activated device?")) return;

    try {

        await api("/admin/remove-device", {
            method: "POST",
            body: JSON.stringify({
                key,
                deviceId
            })
        });

        await loadLicenses();
        await loadUsers();

    } catch (e) {

        alert(e.message);
    }
}

async function revokeLicense(key) {

    if (!confirm("Revoke this license?")) return;

    try {

        await api("/admin/revoke", {
            method: "POST",
            body: JSON.stringify({ key })
        });

        await loadLicenses();
        await loadUsers();

    } catch (e) {

        alert(e.message);
    }
}

</script>

</body>
</html>
    `);
});

// =====================================
// ADMIN LICENSE LIST
// =====================================

app.get("/admin/licenses", adminAuth, (req, res) => {

    const rows = db.prepare(`
        SELECT * FROM licenses
        ORDER BY created_at DESC
    `).all();

    const licenses = rows.map(item => {

        const expired = item.expires_at !== null &&
            Date.now() >= item.expires_at;

        const devices = getDevices(item.key);

        return {

            key: item.key,

            active: Boolean(item.active) && !expired,

            status: !item.active ? "REVOKED" :
                expired ? "EXPIRED" : "ACTIVE",

            expiresAt: item.expires_at,

            createdAt: item.created_at,

            maxDevices: item.max_devices,

            deviceCount: devices.length,

            devices: devices.map(device => ({
                deviceId: device.device_id,
                activatedAt: device.activated_at
            }))
        };
    });

    res.json({
        success: true,
        licenses
    });
});

// =====================================
// NEW: ADMIN USER LIST
// =====================================

app.get("/admin/users", adminAuth, (req, res) => {

    const rows = db.prepare(`
        SELECT
            u.license_key,
            u.device_id,
            u.username,
            u.email,
            u.first_seen,
            u.last_seen,
            l.active,
            l.expires_at
        FROM user_profiles u
        INNER JOIN licenses l
            ON l.key = u.license_key
        ORDER BY u.last_seen DESC
    `).all();

    const users = rows.map(user => {

        const expired = user.expires_at !== null &&
            Date.now() >= user.expires_at;

        const status = !user.active
            ? "REVOKED"
            : expired
                ? "EXPIRED"
                : "ACTIVE";

        return {
            username: user.username,
            email: user.email,
            licenseKey: user.license_key,
            deviceId: user.device_id,
            firstSeen: user.first_seen,
            lastSeen: user.last_seen,
            status
        };
    });

    res.json({
        success: true,
        total: users.length,
        users
    });
});

// =====================================
// ADMIN CREATE LICENSE
// =====================================

app.post("/admin/create", adminAuth, (req, res) => {

    const days = Number(req.body?.days);

    const maxDevices = Number(req.body?.maxDevices);

    if (!Number.isInteger(days) ||
        days < 0 || days > 3650) {

        return res.status(400).json({
            success: false,
            message: "Invalid license duration"
        });
    }

    if (!Number.isInteger(maxDevices) ||
        maxDevices < 0 || maxDevices > 10000) {

        return res.status(400).json({
            success: false,
            message: "Invalid device limit"
        });
    }

    const key = "RYXX-" +
        crypto.randomBytes(12).toString("hex").toUpperCase();

    const expiresAt = days === 0
        ? null
        : Date.now() + days * 86400000;

    db.prepare(`
        INSERT INTO licenses
        (
            key,
            device_id,
            expires_at,
            active,
            created_at,
            max_devices
        )
        VALUES (?, NULL, ?, 1, ?, ?)
    `).run(
        key,
        expiresAt,
        Date.now(),
        maxDevices
    );

    res.json({
        success: true,
        key,
        expiresAt,
        maxDevices
    });
});

// =====================================
// ADMIN REMOVE DEVICE
// =====================================

app.post("/admin/remove-device", adminAuth, (req, res) => {

    const key = req.body?.key;
    const deviceId = req.body?.deviceId;

    if (typeof key !== "string" ||
        typeof deviceId !== "string" ||
        !key.trim() ||
        !deviceId.trim()) {

        return res.status(400).json({
            success: false,
            message: "License key and device ID required"
        });
    }

    const cleanKey = key.trim();
    const cleanDevice = deviceId.trim();

    const result = db.prepare(`
        DELETE FROM license_devices
        WHERE license_key = ?
        AND device_id = ?
    `).run(cleanKey, cleanDevice);

    if (!result.changes) {

        return res.status(404).json({
            success: false,
            message: "Device not found"
        });
    }

    // Remove the associated profile too.

    db.prepare(`
        DELETE FROM user_profiles
        WHERE license_key = ?
        AND device_id = ?
    `).run(cleanKey, cleanDevice);

    res.json({
        success: true,
        message: "Device removed successfully",
        remainingDevices: getDeviceCount(cleanKey)
    });
});

// =====================================
// ADMIN REVOKE
// =====================================

app.post("/admin/revoke", adminAuth, (req, res) => {

    const key = req.body?.key;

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

    res.json({
        success: true,
        message: "License revoked"
    });
});

// =====================================
// VERIFY LICENSE
// =====================================

const verifyLicense = db.transaction((
    key,
    deviceId,
    username,
    email
) => {

    const license = db.prepare(
        "SELECT * FROM licenses WHERE key = ?"
    ).get(key);

    if (!license || !license.active) {

        return {
            success: false,
            status: 403,
            message: "Invalid or revoked license"
        };
    }

    if (license.expires_at !== null &&
        Date.now() >= license.expires_at) {

        return {
            success: false,
            status: 403,
            message: "License expired"
        };
    }

    const existing = db.prepare(`
        SELECT device_id
        FROM license_devices
        WHERE license_key = ?
        AND device_id = ?
    `).get(key, deviceId);

    if (!existing) {

        const count = getDeviceCount(key);

        if (license.max_devices !== 0 &&
            count >= license.max_devices) {

            return {
                success: false,
                status: 403,
                message: "Device limit reached for this license"
            };
        }

        db.prepare(`
            INSERT INTO license_devices
            (license_key, device_id, activated_at)
            VALUES (?, ?, ?)
        `).run(key, deviceId, Date.now());
    }

    const now = Date.now();

    // Save or update the voluntarily supplied profile.

    db.prepare(`
        INSERT INTO user_profiles (
            license_key,
            device_id,
            username,
            email,
            first_seen,
            last_seen
        )
        VALUES (?, ?, ?, ?, ?, ?)

        ON CONFLICT (license_key, device_id)
        DO UPDATE SET

            username = CASE
                WHEN excluded.username != ''
                THEN excluded.username
                ELSE user_profiles.username
            END,

            email = CASE
                WHEN excluded.email != ''
                THEN excluded.email
                ELSE user_profiles.email
            END,

            last_seen = excluded.last_seen
    `).run(
        key,
        deviceId,
        username || "",
        email || "",
        now,
        now
    );

    return {
        success: true,
        status: 200,
        message: "License verified",
        expiresAt: license.expires_at
    };

});

// =====================================
// PUBLIC VERIFY ENDPOINT
// =====================================

app.post("/verify", (req, res) => {

    const key = req.body?.key;
    const deviceId = req.body?.deviceId;

    const username = req.body?.username;
    const email = req.body?.email;

    if (typeof key !== "string" ||
        typeof deviceId !== "string" ||
        !key.trim() ||
        !deviceId.trim()) {

        return res.status(400).json({
            success: false,
            message: "Key and device ID required"
        });
    }

    if (!validOptionalText(username, 40) ||
        !validOptionalText(email, 254)) {

        return res.status(400).json({
            success: false,
            message: "Invalid username or email"
        });
    }

    const cleanUsername =
        typeof username === "string" ? username.trim() : "";

    const cleanEmail =
        typeof email === "string" ? email.trim().toLowerCase() : "";

    if (cleanEmail &&
        !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(cleanEmail)) {

        return res.status(400).json({
            success: false,
            message: "Invalid email address"
        });
    }

    try {

        const result = verifyLicense(
            key.trim(),
            deviceId.trim(),
            cleanUsername,
            cleanEmail
        );

        if (!result.success) {

            return res.status(result.status).json({
                success: false,
                message: result.message
            });
        }

        return res.json({
            success: true,
            message: result.message,
            expiresAt: result.expiresAt
        });

    } catch (e) {

        console.error("License verification error:", e);

        return res.status(500).json({
            success: false,
            message: "Internal license server error"
        });
    }
});

// =====================================
// START SERVER
// =====================================

app.listen(PORT, "0.0.0.0", () => {

    console.log(
        "RYXX License API running on port " + PORT
    );

});
