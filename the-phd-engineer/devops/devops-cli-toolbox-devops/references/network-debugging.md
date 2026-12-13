# Network debugging

Answer "can this host reach that service, and if not, where does it break?" — layer by
layer: interface → routing → DNS → TCP → TLS → HTTP.

## Contents
- Sockets & listeners (ss)
- Interfaces & routes (ip)
- DNS (dig)
- Path & loss (mtr)
- Packets (tcpdump)
- HTTP timing (curl)
- TLS (openssl)
- Port scan / reachability (nmap, nc)

## Sockets & listeners — `ss` (replaces netstat)

```bash
ss -tlnp                 # TCP listening sockets + PID/process (-p needs root)
ss -tanp                 # all TCP sockets + state
ss -s                    # summary counts by state
ss -tn state established '( dport = :443 )'   # filter by state/port
ss -tn dst 10.0.0.5      # connections to a host
```

"Connection refused" → nothing listening on that port (`ss -tlnp` empty) or a firewall
`REJECT`. "Connection timed out" → firewall `DROP` or wrong route/host.

## Interfaces & routes — `ip` (iproute2, replaces ifconfig/route)

```bash
ip -br a                 # brief interface + address list
ip route get 10.0.0.5    # which route/source a packet to that IP takes
ip neigh                 # ARP/NDP table
```

## DNS — `dig`

```bash
dig +short api.example.com
dig api.example.com A +noall +answer
dig +trace example.com   # walk from the root — find where resolution breaks
dig @1.1.1.1 example.com # query a specific resolver (bypass local)
dig -x 10.0.0.5          # reverse lookup
```

Compare `dig @<your-resolver>` vs `dig @1.1.1.1` to isolate a local-resolver problem. Check
`/etc/resolv.conf` and (on systemd) `resolvectl status`.

## Path & loss — `mtr`

```bash
mtr -rwzbc100 host       # report mode, 100 packets, show ASN — per-hop loss/latency
```

Loss that starts at a hop and continues = real loss from there on. Loss at one hop only
that doesn't propagate = that router deprioritizing ICMP (ignore it).

## Packets — `tcpdump`

```bash
tcpdump -ni eth0 host 10.0.0.5 and port 443       # narrow filter — never capture unfiltered on busy hosts
tcpdump -ni any 'tcp[tcpflags] & (tcp-syn|tcp-rst) != 0'   # SYN/RST only
tcpdump -ni eth0 -w capture.pcap host 10.0.0.5    # write, analyze offline in Wireshark
```

Seeing SYN with no SYN-ACK back = the peer/firewall is dropping. RST back = actively
refused.

## HTTP timing — `curl`

```bash
curl -fsS -o /dev/null -w 'dns=%{time_namelookup} conn=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' https://api.example.com
curl -v --resolve api.example.com:443:10.0.0.5 https://api.example.com/   # test a specific backend, bypass DNS
```

The `-w` timing breakdown pinpoints the slow phase (DNS vs connect vs TLS vs server).

## TLS — `openssl`

```bash
openssl s_client -connect host:443 -servername host </dev/null 2>/dev/null | openssl x509 -noout -dates -subject -issuer
echo | openssl s_client -connect host:443 -servername host 2>/dev/null | grep -E 'Protocol|Cipher'
```

Checks cert expiry/chain, SNI, negotiated protocol/cipher. Expired cert and SNI mismatch
are the two most common TLS failures.

## Reachability — `nc` / `nmap`

```bash
nc -vz host 443                 # is the TCP port open?
nmap -Pn -p 22,443 host         # scan specific ports (only hosts you're authorized to)
```

## Pitfalls
- Unfiltered `tcpdump` on a busy interface floods and adds load — always filter.
- `ping` failing doesn't mean "down" — many hosts drop ICMP; test the actual port with `nc`.
- Forgetting `-servername` (SNI) to `openssl s_client` on a shared-IP TLS host → wrong cert.
- `nmap` against hosts you don't own can trigger security alerts.
