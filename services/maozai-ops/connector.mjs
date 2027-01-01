import { Agent } from "node:https";
import WebSocket from "ws";
export function connector(origin, cfg, run, maxPayload = 16384) {
  if (!/^[a-f0-9]{64}$/.test(cfg.key)) throw Error("bad_connector_config");
  let delay = 1000;
  const agent = process.env.NODE_USE_ENV_PROXY === "1" ? new Agent({ proxyEnv: process.env }) : undefined;
  function start() {
    const ws = new WebSocket(origin.replace("https:", "wss:") + "/bridge", {
      headers: { Authorization: "Bearer " + cfg.key },
      handshakeTimeout: 16000,
      agent,
      maxPayload,
    });
    let heartbeat,
      last = Date.now();
    ws.on("error", () => console.error("connector network error"));
    ws.on("open", () => {
      console.log("connected", new Date().toISOString());
      delay = 1000;
      heartbeat = setInterval(() => {
        if (Date.now() - last > 80000) ws.terminate();
        else if (ws.readyState === 1) ws.send("ping");
      }, 25000);
    });
    ws.on("message", async (raw) => {
      last = Date.now();
      if (String(raw) === "pong") return;
      const { id, body } = JSON.parse(String(raw));
      let response;
      try {
        response = await run(body);
      } catch (e) {
        response = { status: e.status || 503 };
        if (!e.status) console.error("connector unavailable", new Date().toISOString());
      }
      const payload = JSON.stringify({ id, response });
      if (ws.readyState === 1)
        ws.send(Buffer.byteLength(payload) > 8000000 ? JSON.stringify({ id, response: { status: 413 } }) : payload);
    });
    ws.on("close", (code) => {
      console.log("disconnected", code);
      clearInterval(heartbeat);
      setTimeout(start, delay);
      delay = Math.min(30000, delay * 2);
    });
  }
  start();
}
