#!/bin/sh
# Explicit first installation only; never invoked by update or gateway startup.
set -eu
if [ -z "${HERMES_HOME:-}" ]; then
  if [ "$(uname -s)" = Linux ] && [ -d /opt/data/skills ]; then HERMES_HOME=/opt/data; else HERMES_HOME="$HOME/.hermes"; fi
fi
PY="${TAVERN_PYTHON:-}"
if [ -z "$PY" ]; then
  if [ -x /opt/hermes/.venv/bin/python ]; then PY=/opt/hermes/.venv/bin/python; else PY="$(command -v python3)"; fi
fi
# The resolver owns program/data separation, port and conflict refusal.
export HERMES_HOME
exec "$PY" -B "$HERMES_HOME/scripts/nora-instance.py" initialize
