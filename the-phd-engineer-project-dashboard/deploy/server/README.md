# The dashboard on a server

For a Compute Engine VM, an Amazon EC2 instance or a Utho cloud server. The full walkthrough,
with what each cloud needs, is [`../CLOUDS.md`](../CLOUDS.md), section 4.

1. Copy the settings with `cp phd.env.example phd.env`, and fill in the copy.
2. Start both containers with `sudo docker compose --env-file phd.env up -d --build`.

| File | What it is |
|---|---|
| `compose.yaml` | two containers: the app (built from `../../Dockerfile`), and Caddy in front of it for HTTPS. Only Caddy's ports 80 and 443 are published |
| `caddy/Caddyfile` | Caddy's whole configuration: serve `PHD_DOMAIN` over HTTPS and pass every request to the app. The folder is mounted, not the file |
| `phd.env.example` | every setting a server needs, with the secrets left empty. Copy it to `phd.env` |
| `.gitignore` | keeps `phd.env` and `secrets/` out of the repository |

Two things are never committed and never enter the image (`../../.dockerignore` leaves the whole
`deploy/` folder out of the build): `phd.env`, and `secrets/`, the folder for a Google credential
file when the server is not on Google Cloud.

`test/clouds.test.ts` holds this folder, `../CLOUDS.md` and the code to each other: the port, the
settings' names, the health-check path and the routes the guide calls.
