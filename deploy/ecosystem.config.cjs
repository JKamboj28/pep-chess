// PM2 processes for PEP Chess. Older deployments used other names (pepchess-web,
// pepchess-frontend, mp-server, pep-backend) on the same ports: stop those before
// the first install (DEPLOY.md section 3). The tipbot and pepecoind are not
// managed here.
//   pm2 startOrReload deploy/ecosystem.config.cjs && pm2 save
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const conf = process.env.PEPCHESS_CONF_DIR || "/etc/pepchess";

module.exports = {
  apps: [
    {
      // Game server: serves the built site, the API and the websocket on one port.
      name: "pepchess-mp",
      cwd: root,
      script: "mp-server/index.js",
      node_args: "--env-file=" + path.join(conf, "mp.env"),
      env: { NODE_ENV: "production" },
      max_memory_restart: "400M",
      kill_timeout: 8000,
    },
    {
      // Private escrow service (127.0.0.1 only). Without a wallet configured it
      // reports "unavailable" and the site keeps offering free games.
      name: "pepchess-api",
      cwd: path.join(root, "pep-chess-backend"),
      script: path.join(root, "pep-chess-backend/.venv/bin/python"),
      args: "-m uvicorn main:app --host 127.0.0.1 --port 8001 --env-file " + path.join(conf, "api.env"),
      interpreter: "none",
      max_memory_restart: "300M",
      kill_timeout: 8000,
    },
  ],
};
