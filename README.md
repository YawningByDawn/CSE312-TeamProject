# CSE312-TeamProject

**Gobble Grove**, a multiplayer eat-and-evolve arena game. Live at https://hungrygod.com.

Start as a millipede, eat food and smaller creatures, and evolve through 48 species over 11 tiers, from prehistoric
up to mythical. The world has five biomes; every creature has a home biome and wastes away if it stays out too long.
Red outlines can eat you, green ones you can eat. Only logged-in players can play.

## Run locally

```
docker compose up
```

Open http://localhost:8080. No `.env` is needed; `compose.yaml` has defaults (`.env.example` lists the settings).

## Layout

| Path | What |
|---|---|
| `app/arena` | the game client: TypeScript, Vite, Canvas 2D |
| `app/websocket` | the game server: the arena runs here, ticked `TICK_RATE` times a second (20) |
| `app/training` | offline reinforcement learning for the bots |
| `auth` | register, login, logout; issues the RS256 JWT in the `authToken` cookie |
| `nginx`, `db` | the stack's proxy and Postgres |
| `deploy` | the server's host nginx config and `deploy` script |

The socket at `/ws` accepts only a valid login. Its JSON messages are defined in `app/websocket/messages.go`.

## Learned bots

`BOT_LEARNED` (0 to 1, default 1: every bot) is the share of bots steered by small networks trained with PPO in a
headless copy of the arena (`app/websocket/policy.json`, and `policy_small.json` while a bot is small); the rest use
rule-based brains. Every bot is a hunter, a forager or mixed, and learned bots were trained to play their role. Bots
are most of what the server's tick costs, so a player who spawns takes the place of the bot with the least xp (never
the apex bot): the arena stays at about 240 creatures however many play, down to 60 bots. How they were trained, and
how they fare against the rule-based bots: `app/training/README.md`. To retrain and ship a new policy:

```bash
cd app
python3 -m venv .venv && .venv/bin/pip install -r training/requirements.txt
go build -o training/gym ./cmd/gym
./training/gym -demos demos.bin -samples 600000
.venv/bin/python training/clone.py demos.bin --epochs 40 --out training/clone
.venv/bin/python training/train.py --minutes 30 --init training/clone/checkpoint.pt --demos demos.bin
./training/gym -eval -policy training/runs/policy.json -secs 600
cp training/runs/policy.json training/runs/policy_check.json websocket/
# a small creatures' policy: train with --maxtier 3 into another --out, then copy its policy.json and policy_check.json to websocket/policy_small.json and policy_small_check.json
```

CPU-only PyTorch is enough: `pip install torch --index-url https://download.pytorch.org/whl/cpu`.

## Deploy (Ubuntu server)

Host nginx terminates HTTPS and forwards to the stack on `127.0.0.1:8080`.

1. Point a DNS A record for your domain at the server.
2. Install Docker, nginx and Certbot:
   ```
   curl -fsSL https://get.docker.com | sudo sh
   sudo apt install -y nginx certbot
   ```
3. Clone the repo and create `.env` from `.env.example` with real passwords and `HTTP_BIND=127.0.0.1:8080`.
4. Get a certificate (it renews itself the same way):
   ```
   sudo certbot certonly --standalone -d your-domain.com \
     --pre-hook "systemctl stop nginx" --post-hook "systemctl start nginx"
   ```
5. Install the host nginx config with your domain:
   ```
   sudo cp deploy/host-nginx.conf /etc/nginx/sites-available/webproject
   sudo sed -i 's/your-domain.com/YOUR_DOMAIN/g' /etc/nginx/sites-available/webproject
   sudo ln -s /etc/nginx/sites-available/webproject /etc/nginx/sites-enabled/
   sudo rm /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx
   ```
6. Link the deploy command once, then run `deploy` to start the app or redeploy `main`:
   ```
   chmod +x deploy/deploy.sh
   sudo ln -sf "$PWD/deploy/deploy.sh" /usr/local/bin/deploy
   deploy
   ```
