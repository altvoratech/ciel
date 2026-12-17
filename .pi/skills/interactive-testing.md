---
name: interactive-testing
description: Test and debug Ciel's interactive mode in a controlled tmux terminal.
---

# Testing Ciel Interactive Mode with tmux

Run the TUI in a controlled terminal (from the repo root, two directories above this skill):

```bash
tmux new-session -d -s pi-test -x 80 -y 24
tmux send-keys -t pi-test "./test.sh ./scripts/ciel-dev.sh --offline" Enter
sleep 3 && tmux capture-pane -t pi-test -p     # capture after startup
tmux send-keys -t pi-test "your prompt here" Enter
tmux send-keys -t pi-test Escape               # special keys (also C-o for ctrl+o, etc.)
tmux kill-session -t pi-test
```

For a full smoke test, run `make ciel` first. Start tmux in a temporary project
and launch the checkout's `.artifacts/ciel --offline --no-extensions --model fixture/local`
with a temporary `HOME` and `CIEL_CODING_AGENT_DIR` configured for a loopback model
like the one in `scripts/ciel-smoke.mjs`. Submit a prompt and check the reply,
then reopen with `--continue` using the same profile. Startup alone is insufficient.
