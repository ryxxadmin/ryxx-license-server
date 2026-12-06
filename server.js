
const express = require("express");
const crypto = require("crypto");

const app = express();
app.use(express.json());

const ADMIN_SECRET = process.env.ADMIN_SECRET;

const licenses = new Map();

app.get("/", (req, res) => {
  res.send("RYXX License Server is running!");
});

app.post("/verify", (req, res) => {
  const { key } = req.body;

  if (!key || !licenses.has(key)) {
    return res.status(403).json({
      success: false,
      message: "Invalid license key"
    });
  }

  res.json({ success: true, message: "License verified" });
});

app.post("/admin/create", (req, res) => {
  if (!ADMIN_SECRET ||
      req.headers.authorization !== ADMIN_SECRET) {
    return res.status(401).json({ success: false });
  }

  const key = "RYXX-" +
    crypto.randomBytes(8).toString("hex").toUpperCase();

  licenses.set(key, true);

  res.json({ success: true, key });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("RYXX server running on " + PORT);
});
         
