# SSH & tmux

Reaching hosts through bastions, forwarding ports safely, and keeping long operations alive
across a dropped connection.

## Contents
- SSH config
- Jump hosts (ProxyJump)
- Tunnels (-L/-R/-D)
- Connection multiplexing (ControlMaster)
- Agent forwarding hygiene
- tmux essentials
- mosh

## SSH config (`~/.ssh/config`)

Encode hosts once instead of typing long commands:

```
Host bastion
  HostName bastion.example.com
  User ops
  IdentityFile ~/.ssh/id_ed25519

Host app-*
  User deploy
  ProxyJump bastion            # reach private hosts through the bastion
  ServerAliveInterval 30       # keepalive so idle sessions don't drop
```

Then `ssh app-web-1` just works (jumps through the bastion). Prefer **ed25519** keys.

## Jump hosts — ProxyJump

```bash
ssh -J bastion.example.com app-web-1     # one-off; or set ProxyJump in config
```

`ProxyJump` (`-J`) replaced the old `ProxyCommand ... nc` pattern — cleaner and no `nc`
needed on the bastion.

## Tunnels

```bash
ssh -L 5432:db.internal:5432 bastion     # local:  localhost:5432 -> db.internal:5432 via bastion
ssh -R 8080:localhost:80 remote          # remote: expose your local :80 on remote:8080
ssh -D 1080 bastion                       # dynamic: SOCKS proxy for browsing through bastion
```

Local forward (`-L`) is the common one: reach a private DB/service through the bastion as if
it were local. Add `-N` (no shell) and `-f` (background) for a pure tunnel.

## Connection multiplexing — ControlMaster

Reuse one TCP connection for many sessions (instant subsequent `ssh`/`scp`, one auth):

```
Host *
  ControlMaster auto
  ControlPath ~/.ssh/cm-%r@%h:%p
  ControlPersist 10m
```

Great when a script runs many `ssh host cmd` calls — avoids re-handshaking each time.

## Agent forwarding hygiene

- `ssh -A` forwards your agent so you can hop further — but a compromised intermediate host
  can use your keys while connected. **Only forward to hosts you trust**; prefer `ProxyJump`
  (which doesn't expose the agent to the middle host) over `-A` chaining.

## tmux essentials

Keep long operations (migrations, deploys, `tcpdump`) alive across disconnects:

```bash
tmux new -s work            # start named session
# detach: Ctrl-b d          reattach: tmux attach -t work
tmux ls                     # list sessions
# Ctrl-b "  split horizontal   Ctrl-b %  split vertical   Ctrl-b arrow  move
```

Run anything risky-to-interrupt inside tmux so a dropped SSH doesn't kill it.

## mosh

`mosh user@host` — a roaming, latency-tolerant alternative to SSH for flaky/high-latency
links (local echo, survives IP changes/sleep). Needs mosh installed server-side + UDP ports
open.

## Pitfalls
- No `ServerAliveInterval` → idle sessions drop through NAT/firewalls mid-operation.
- Agent forwarding (`-A`) to untrusted hosts leaks key use — use ProxyJump instead.
- Long jobs run in a bare SSH session die on disconnect — use tmux (or `nohup`/`systemd-run`).
