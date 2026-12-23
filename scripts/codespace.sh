#!/usr/bin/env bash
# Start optlab inside a GitHub Codespace, in the background (run by .devcontainer/devcontainer.json every time the
# codespace starts; safe to run again by hand). Its log is /tmp/optlab.log. The codespace forwards port 8600 as a
# private address that only your GitHub login can open.
cd "$(dirname "$0")/.."
if [ ! -x .venv/bin/python ]; then python3 -m venv .venv && .venv/bin/pip install --quiet -r requirements.txt; fi
up() { curl -s -o /dev/null --max-time 2 http://localhost:8600/api/version; }
if up; then echo "optlab is already running on port 8600"; exit 0; fi
setsid nohup bash scripts/run.sh > /tmp/optlab.log 2>&1 < /dev/null &
for _ in $(seq 1 40); do
  if up; then echo "optlab is running on port 8600: open it from the PORTS tab"; exit 0; fi
  sleep 1
done
echo "optlab didn't start; the end of /tmp/optlab.log:"; tail -20 /tmp/optlab.log; exit 1
