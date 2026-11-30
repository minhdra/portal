// Điểm vào của container fetcher. Biến môi trường: FETCHER_TOKEN (bắt buộc), PORT (3200), FETCH_ALLOWED_PORTS ("80,443,8080,8443").
import { createFetcherServer } from "./server.mjs";
import { parsePorts } from "./url.mjs";

let server;
try {
  server = createFetcherServer({ token: process.env.FETCHER_TOKEN ?? "", allowedPorts: parsePorts(process.env.FETCH_ALLOWED_PORTS) });
} catch (e) {
  console.error(`[fetcher] không khởi động: ${e.message}`);
  process.exit(1);
}
const port = Number(process.env.PORT) || 3200;
server.listen(port, "0.0.0.0", () => console.log(`[fetcher] nghe :${port}`));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)));
