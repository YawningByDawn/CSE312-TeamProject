# CSE312-TeamProject

**Gobble Grove**, a multiplayer eat-and-evolve arena game. Live at https://hungrygod.com.

Start as a millipede, eat food and smaller creatures, and evolve through 48 species over 11 tiers, from prehistoric
up to mythical. The world has five biomes; every creature has a home biome and wastes away if it stays out too long.
Red outlines can eat you, green ones you can eat. Only logged-in players can play.

## Run it on your computer

### What you need

- **Docker** with Compose: [Docker Desktop](https://www.docker.com/products/docker-desktop/) on Windows or macOS, or
  Docker Engine with the Compose plugin on Linux. Start it before the steps below.
- **Git**, to download the code.

That is all. Go, Node and Postgres are not needed on your computer: everything builds and runs inside Docker.

### Start the game

1. Download the code:
   ```bash
   git clone https://github.com/YawningByDawn/CSE312-TeamProject.git
   ```
   ```bash
   cd CSE312-TeamProject
   ```
2. Build and start everything (the game server, the login service, the database and the web proxy):
   ```bash
   docker compose up --build
   ```
   The first time takes a few minutes while Docker downloads and builds the images; after that it starts in seconds.
   Leave this terminal open: the game runs for as long as it does.
3. Open **http://localhost:8080** in your browser.
4. Make an account: type a username (3 to 20 letters, digits or `_`) and a password (8 to 72 characters), then press
   **Register**. That logs you in. Next time, press **Log in** instead.
5. Press **Play**.

To play against yourself, open a private window (or another browser), register a second account and press Play there
too. Both play in the same world, with the bots.

### Controls

| | Keyboard and mouse | Touch screen |
|---|---|---|
| Move | point the mouse, or W A S D / arrow keys | drag |
| Boost | Space or left click | Boost button |
| Skill | E, Shift or right click | Skill button |
| Dive (sea and amphibious creatures, in water) | Q | Dive button |
| Evolve, when offered | 1, 2, 3 or click a card | tap a card |
| Spend a stat point (bite, skill, max HP, speed, regen) | Z, X, C, V, B | tap the stat |
| Evolution tree | T | the link on the menu |
| Play again after dying | Enter | the button |

Eat food and creatures outlined in green; run from the ones outlined in red. A bigger creature's tail is its weak spot.

### Stop, restart, reset

- **Stop**: press Ctrl+C in the terminal running it (or run `docker compose down` from the project folder).
- **Start again**: `docker compose up --build`. Accounts are kept. The game world (creatures, food, leaderboard)
  starts fresh every time the server starts.
- **After pulling new code** (`git pull`): the same `docker compose up --build`, so the images are rebuilt with it.
- **Delete every account** and start from nothing: `docker compose down -v`.

### Settings (optional)

No settings are needed. To change one, copy `.env.example` to a file named `.env` in the project folder, edit it, and
start again:

| Setting | Default | What it does |
|---|---|---|
| `HTTP_BIND` | `8080` | the port the game is on (http://localhost:8080) |
| `BOT_LEARNED` | `1.0` | the share of bots steered by the trained networks, 0 to 1 (0: all rule-based, lighter on the CPU) |
| `TICK_RATE` | `20` | server updates a second |
| `POSTGRES_PASSWORD`, `AUTH_DB_PASSWORD`, `APP_DB_PASSWORD` | `postgres`, `auth`, `app` | the database's passwords: change them on a real server |

### If something goes wrong

- **"port is already allocated"** or the page will not load: another program is using port 8080. Put
  `HTTP_BIND=9090` in `.env`, start again, and open http://localhost:9090.
- **"Cannot connect to the Docker daemon"**: Docker is not running. Start Docker Desktop (or `sudo systemctl start
  docker` on Linux) and try again.
- **The menu says the username is taken**: pick another one, or press Log in if it is yours.
- **Changes you pulled do not show**: run `docker compose up --build`, not just `docker compose up`.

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
