# Realtime — global WebSocket sync

Realtime is a globally distributed **Elixir cluster on the Erlang VM**, using the
**Phoenix PubSub** engine to handle **millions of concurrent WebSockets** with
low-latency message passing and minimal database load.

## Three capabilities

- **Broadcast** — ephemeral message passing **at the edge**. Clients send to a topic
  channel; the engine routes via the nearest geographic node (e.g. Frankfurt ↔
  Amsterdam) — the data **never touches the Postgres disk**. Best for cursors, chat,
  live signals.
- **Presence** — distributed state sync using **CRDTs** (Conflict-free Replicated
  Data Types). An in-memory key-value store tracking connection state with eventual
  consistency — online/offline indicators, multiplayer collaboration across
  high-churn networks.
- **Postgres Changes** — DB streaming. The cluster opens a **logical replication
  slot** and polls the **WAL**; on a row mutation it isolates the change, cross-refs
  it against subscribed client ids, and streams JSON packets over the sockets. The
  most powerful but heaviest — it holds a replication slot and scales worse than
  Broadcast for high-fanout. Prefer **Broadcast** for pure real-time messaging;
  reserve Postgres Changes for genuinely needing DB-truth streaming.

## Payload discipline

Big JSON payloads spike latency and burn bandwidth, cutting aggregate throughput. Keep
messages small; monitor **Realtime Reports** (channel joins/sec, payload metrics) to
stay within plan quotas.

## Channel authorization via Postgres RLS (the clever part)

Instead of a separate auth system, private-channel auth is **proxied through
Postgres**. When a client subscribes to a private channel, Realtime runs an
**instantaneous, ephemeral transaction** against the physical **`realtime.messages`**
table: it executes an `INSERT`/`SELECT` injected with the client's JWT claims and the
target topic (`realtime.topic()`), and Postgres evaluates it against **your RLS
policies**. If the policy passes, the subscription is authorized; then Realtime
immediately issues a **`ROLLBACK`**, leaving zero footprint on disk. Result: WebSocket
subscriptions are protected by the **exact same RLS boundaries** as REST.

```sql
-- authorize users to receive messages on their own room channel
create policy "read own room" on realtime.messages for select to authenticated
using ( realtime.topic() = ('room:' || (select auth.uid())::text) );
```

## Topic-wise official reference URLs

- Realtime architecture — https://supabase.com/docs/guides/realtime/architecture
- Broadcast — https://supabase.com/docs/guides/realtime/broadcast
- Authorization (RLS channel auth) — https://supabase.com/docs/guides/realtime/authorization
- Realtime reports — https://supabase.com/docs/guides/realtime/reports
