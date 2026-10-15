# Bot dashboard

Local control page for the bot runner. Serves on 127.0.0.1 only (default port 8099); no accounts, never reads `.env`.

    cd bots/dashboard
    npm install
    npm start                      # http://127.0.0.1:8099
    # PORT=8100 and BOTS_DIR=<path to bots folder> are optional (default: the parent folder)

See it populated without the runner:

    npm run fixtures               # writes sample files to .scratch/bots
    $env:BOTS_DIR = "$PWD\.scratch\bots"; npm start

Files (relative to the bots folder): reads `state/status.json`, `state/log.jsonl`, `reports/*.md`; writes `state/control.json` (atomic) and, when starting the runner, `state/runner.pid` and `state/runner.out.log`. The Start buttons run `npm start` (live) or `npm run dry` in the bots folder.

Safety: Host header must be localhost/127.0.0.1; POSTs need JSON content type plus `x-dashboard: 1`.

Tests: `npm test`, `npm run typecheck`.
