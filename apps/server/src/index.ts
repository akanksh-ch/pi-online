// Bridge: browser WebSocket <-> `pi --mode rpc` (JSON lines on stdin/stdout).
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { WebSocketServer } from "ws";

const port = Number(process.env.PORT ?? 8080);
const pi = spawn("pi", ["--mode", "rpc"], {
  cwd: process.env.WORKSPACE ?? process.cwd(),
  stdio: ["pipe", "pipe", "inherit"],
});
pi.on("exit", (code) => process.exit(code ?? 1));

const wss = new WebSocketServer({ port });

// One pi process, every connected client sees every event.
createInterface({ input: pi.stdout }).on("line", (line) => {
  for (const client of wss.clients) client.send(line);
});

wss.on("connection", (ws) => {
  ws.on("message", (data) => pi.stdin.write(`${data}\n`));
});

console.log(`ws://localhost:${port} -> pi --mode rpc`);
