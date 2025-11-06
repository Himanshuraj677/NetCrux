// server/index.js
import express from "express";
import http from "http";
import { Server } from "socket.io";
import { v4 as uuidv4 } from "uuid";
import dotenv from "dotenv";

// Load .env variables
dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
  maxHttpBufferSize: 1e7,
});

// Environment variables with defaults
const PORT = process.env.PORT || 8090;
const ROOT_DOMAIN = process.env.ROOT_DOMAIN || "tunnel.hcodes.tech";

const clients = new Map(); // tunnelName -> socket
const pendingRequests = new Map(); // id -> promise resolver

io.on("connection", (socket) => {
  console.log("🔌 Socket connected:", socket.id);

  socket.on("register", ({ name }) => {
    const assigned = name || uuidv4().slice(0, 8);
    clients.set(assigned, socket);
    socket.tunnelName = assigned;
    console.log(`✅ Client registered as ${assigned}`);

    socket.emit("registered", {
      assigned,
      url: `https://${assigned}.${ROOT_DOMAIN}`,
    });
  });

  socket.on("disconnect", () => {
    if (socket.tunnelName) {
      console.log(`❌ Client ${socket.tunnelName} disconnected`);
      clients.delete(socket.tunnelName);
    }
  });

  socket.on("response", (msg) => {
    const { id, statusCode, headers, bodyB64 } = msg;
    const pending = pendingRequests.get(id);
    if (!pending) return;
    pending.resolve({ statusCode, headers, bodyB64 });
    pendingRequests.delete(id);
  });
});

app.use(express.raw({ type: "*/*", limit: "10mb" }));

// ✅ Catch-all route
app.all("{*any}", async (req, res) => {
  const host = req.headers.host || "";
  const subdomain = host.replace(`.${ROOT_DOMAIN}`, "");

  if (!subdomain || subdomain === ROOT_DOMAIN) {
    return res.status(200).send("Tunnel service is running 🚀");
  }

  const socket = clients.get(subdomain);
  if (!socket) {
    return res.status(502).send(`No active tunnel for ${subdomain}`);
  }

  const id = uuidv4();
  const path = req.originalUrl;

  const payload = {
    id,
    method: req.method,
    path,
    headers: req.headers,
    bodyB64:
      req.body && req.body.length
        ? Buffer.from(req.body).toString("base64")
        : null,
  };

  const promise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error("Timeout waiting for client response"));
    }, 30_000);

    pendingRequests.set(id, {
      resolve: (resp) => {
        clearTimeout(timeout);
        resolve(resp);
      },
    });
  });

  socket.emit("request", payload);

  try {
    let { statusCode, headers, bodyB64 } = await promise;

    // ==============================
    // 🔧 REWRITE SECTION STARTS HERE
    // ==============================

    // 1️⃣ Redirect fix
    if (headers?.location) {
      try {
        const loc = new URL(
          headers.location,
          `http://${subdomain}.${ROOT_DOMAIN}`
        );
        if (
          loc.hostname === "localhost" ||
          loc.hostname.startsWith("127.") ||
          loc.hostname === "::1"
        ) {
          loc.hostname = `${subdomain}.${ROOT_DOMAIN}`;
          loc.protocol = "https:";
          headers.location = loc.toString();
          console.log(
            `🔁 Redirect rewritten for ${subdomain}: ${headers.location}`
          );
        }
      } catch (err) {
        console.warn("⚠️ Redirect rewrite failed:", err.message);
      }
    }

    // 2️⃣ Cookie fix
    if (headers?.["set-cookie"]) {
      let cookies = headers["set-cookie"];
      if (!Array.isArray(cookies)) cookies = [cookies];
      headers["set-cookie"] = cookies.map((cookie) => {
        if (/Domain=localhost/i.test(cookie)) {
          return cookie.replace(
            /Domain=localhost/i,
            `Domain=${subdomain}.${ROOT_DOMAIN}`
          );
        }
        return cookie;
      });
      console.log(`🍪 Cookie domain fixed for ${subdomain}`);
    }

    // 3️⃣ HTML rewrite
    if (bodyB64 && headers["content-type"]?.includes("text/html")) {
      let html = Buffer.from(bodyB64, "base64").toString("utf8");
      html = html.replace(
        /http:\/\/localhost:\d+/g,
        `https://${subdomain}.${ROOT_DOMAIN}`
      );
      bodyB64 = Buffer.from(html).toString("base64");
      console.log(`🧩 Rewrote HTML for ${subdomain}`);
    }

    // ==============================
    // 🔧 REWRITE SECTION ENDS HERE
    // ==============================

    // Forward headers & response
    for (const [k, v] of Object.entries(headers || {})) {
      if (["transfer-encoding", "connection"].includes(k.toLowerCase()))
        continue;
      res.setHeader(k, v);
    }

    res.status(statusCode || 200);
    if (bodyB64) {
      res.send(Buffer.from(bodyB64, "base64"));
    } else {
      res.send();
    }
  } catch (err) {
    console.error("Routing error:", err.message);
    res.status(504).send("Gateway Timeout");
  }
});

server.listen(PORT, () => {
  console.log(`🌍 Tunnel server listening on port ${PORT}`);
  console.log(`🌐 Root domain: ${ROOT_DOMAIN}`);
});
