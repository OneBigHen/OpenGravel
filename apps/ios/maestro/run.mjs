// Runs the ride-day flows on a booted simulator:
//   node apps/ios/maestro/run.mjs http://localhost:3000 [M11 M16 ...]
//
// It stands between the app (PORT) and the OpenGravel server, and the flows steer it
// through PORT + 1:
//   /ride  the simulated bike sets off down the road, one fresh position a second
//   /stand back to the start, standing still
//   /down  every connection is cut, as if the signal went; /up brings it back
//
// The positions are set one by one because `simctl location start` stamps them all with the
// time it began, and the app is right to refuse those as old.
import { execFile, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { fileURLToPath } from "node:url";

const PORT = 3259;
const ROAD = [[40.8759, -75.7324], [40.865, -75.745], [40.845, -75.77], [40.82, -75.8], [40.8, -75.84]];
const METERS_PER_SECOND = 13;

const upstream = new URL(process.argv[2] ?? "http://localhost:3000");
const wanted = process.argv.slice(3);
const flowsDir = fileURLToPath(new URL("../../../.maestro/", import.meta.url));
const flows = readdirSync(flowsDir).filter((name) => name.endsWith(".yaml") && (wanted.length === 0 || wanted.some((id) => name.startsWith(id))));

const connections = new Set();
let signal = true;
let leftAt = null;

function positionAfter(meters) {
  let left = meters;
  for (let index = 1; index < ROAD.length; index += 1) {
    const [fromLat, fromLon] = ROAD[index - 1];
    const [toLat, toLon] = ROAD[index];
    const length = 111_320 * Math.hypot(toLat - fromLat, (toLon - fromLon) * Math.cos((fromLat * Math.PI) / 180));
    if (left <= length) return [fromLat + ((toLat - fromLat) * left) / length, fromLon + ((toLon - fromLon) * left) / length];
    left -= length;
  }
  return ROAD.at(-1);
}

function sendPosition() {
  const seconds = leftAt === null ? 0 : (Date.now() - leftAt) / 1000;
  const [lat, lon] = positionAfter(seconds * METERS_PER_SECOND);
  return new Promise((resolve) => {
    execFile("xcrun", ["simctl", "location", "booted", "set", `${lat.toFixed(6)},${lon.toFixed(6)}`], (error) => {
      if (error) console.error(`could not set the simulator's position: ${error.message}`);
      resolve();
    });
  });
}

const client = upstream.protocol === "https:" ? https : http;
const gate = http.createServer((request, response) => {
  const forwarded = client.request(upstream, {
    path: request.url, method: request.method, headers: { ...request.headers, host: upstream.host },
  }, (answer) => {
    response.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(response);
    answer.on("error", () => response.destroy());
  });
  forwarded.on("error", () => response.destroy());
  response.on("close", () => forwarded.destroy());
  request.pipe(forwarded);
});
gate.on("connection", (socket) => {
  if (!signal) { socket.destroy(); return; }
  connections.add(socket);
  socket.on("close", () => connections.delete(socket));
});

const control = http.createServer((request, response) => {
  const order = request.url?.slice(1);
  if (order === "ride") leftAt = Date.now();
  else if (order === "stand") leftAt = null;
  else if (order === "up") signal = true;
  else if (order === "down") {
    signal = false;
    for (const socket of connections) socket.destroy();
  } else { response.writeHead(404).end("unknown"); return; }
  response.end(order);
});

const listen = (server, port) => new Promise((resolve, reject) => { server.on("error", reject); server.listen(port, "127.0.0.1", resolve); });
await listen(gate, PORT);
await listen(control, PORT + 1);

let riding = true;
const ticking = (async () => {
  while (riding) {
    await sendPosition();
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
})();

const failed = [];
for (const flow of flows) {
  const code = await new Promise((resolve, reject) => {
    const child = spawn("maestro", ["test", flowsDir + flow], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (code !== 0) failed.push(flow);
}

riding = false;
await ticking;
for (const server of [gate, control]) { server.close(); server.closeAllConnections(); }
console.log(failed.length === 0 && flows.length > 0 ? `${flows.length} of ${flows.length} flows passed` : `failed: ${failed.join(", ") || "no flow matched"}`);
process.exitCode = failed.length === 0 && flows.length > 0 ? 0 : 1;
