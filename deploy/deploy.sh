#!/bin/sh
# Deploys main (Gobble Grove). Run it from anywhere once linked (`sudo ln -s "$PWD/deploy/deploy.sh" /usr/local/bin/deploy`).
# All the work is in a function that runs only once sh has read the whole file: checking out main rewrites this file under it.
set -e

deploy() {
	cd "$(dirname "$(readlink -f "$0")")/.."
	git fetch origin main
	git checkout main
	git pull --ff-only origin main
	docker compose up -d --build
}

deploy
exit
