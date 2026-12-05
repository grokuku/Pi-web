# Pi-Web sous Windows avec WSL2 — déploiement de l'image publiée

Pi-Web tourne dans Docker **Engine** installé *dans* une distribution Ubuntu
WSL2 — pas de Docker Desktop (Docker Engine est sous licence Apache 2.0). L'image
est **préconstruite** (publiée par GitHub Actions sur GHCR) : elle est simplement
**tirée**, jamais construite sur le poste. Les modèles LLM passent par le gateway
local de l'entreprise côté Windows (cf. `docs/gateway-entreprise.md`).

```
Navigateur Windows ──► http://localhost:3000 ──► conteneur pi-web (network_mode: host)
                                                      └─► http://127.0.0.1:4000/v1 ──► AiGateway (Windows)
```

## 1. Installer WSL (PowerShell administrateur)

```powershell
wsl --install -d Ubuntu-24.04
```

Redémarrer si demandé, ouvrir « Ubuntu » et créer l'utilisateur Linux. Si la
commande est bloquée par une stratégie d'entreprise, passer par le support IT
(fonctionnalités « Sous-système Windows pour Linux » + « Plateforme de machine
virtuelle »).

## 2. `%USERPROFILE%\.wslconfig` puis `wsl --shutdown`

```ini
[general]
instanceIdleTimeout=-1

[wsl2]
networkingMode=mirrored
vmIdleTimeout=-1
```

Contrôle depuis Ubuntu : `wslinfo --networking-mode` → `mirrored`.

- `networkingMode=mirrored` : **indispensable** — sans lui, `127.0.0.1` dans WSL
  ne désigne pas Windows et le gateway LLM est injoignable.
- Les deux `*IdleTimeout=-1` : par défaut WSL **arrête la distribution** peu après
  la fermeture du dernier terminal Ubuntu, même si Docker y tourne → Pi-Web reçoit
  un `SIGTERM` et s'arrête.

Après un redémarrage du PC, ouvrir Ubuntu une fois (`wsl -d Ubuntu-24.04 -- true`) :
le conteneur repart grâce à `restart: unless-stopped`.

## 3. Docker Engine sous Ubuntu (sans Docker Desktop)

Lancer en **utilisateur normal** (`sudo` est demandé au besoin), avec systemd
actif (`ps -p 1 -o comm=` → `systemd` ; sinon `[boot]` / `systemd=true` dans
`/etc/wsl.conf`, puis `wsl --shutdown`).

```bash
# Procédure officielle https://docs.docker.com/engine/install/ubuntu/
sudo apt-get update && sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"   # puis fermer/rouvrir le terminal Ubuntu
```

## 4. Dossiers de données (propriétaire **root** obligatoire)

Le conteneur tourne en root : un cache appartenant à un autre utilisateur est
refusé (`[cbm] ancestry component validation failed (errno 17)` → indexation
impossible).

```bash
PI_WEB_HOME="${PI_WEB_HOME:-$HOME/pi-web}"
mkdir -p "$PI_WEB_HOME"   # le parent reste à l'utilisateur
for d in pi-data pi-projects pi-sessions pi-appdata pi-unipi; do
  sudo install -d -m 755 -o root -g root "$PI_WEB_HOME/$d"
done
```

## 5. Proxy d'entreprise : exclure la boucle locale

WSL hérite du proxy HTTP de Windows **sans exception locale** : les appels à
`127.0.0.1` partent vers le proxy, qui répond `502`. Dans `~/.bashrc` :

```bash
export NO_PROXY="${NO_PROXY:+$NO_PROXY,}localhost,127.0.0.1,::1"
export no_proxy="$NO_PROXY"
```

## 6. Lancer Pi-Web

L'image étant préconstruite, **aucun clone Linux n'est nécessaire** : le fichier
compose peut vivre n'importe où (y compris sous `/mnt/c` — le problème CRLF du
build local a disparu avec le build).

```yaml
# pi-web-wsl.yml
services:
  pi-web:
    image: ghcr.io/grokuku/pi-web:test
    container_name: pi-web
    # `host` + WSL « mirrored » : 127.0.0.1 = loopback Windows, le gateway
    # (port 4000) est donc joignable sans règle de pare-feu. En bridge,
    # 127.0.0.1 désignerait le conteneur lui-même. Pas de section `ports`.
    network_mode: host
    volumes:
      - ${PI_WEB_HOME:-$HOME/pi-web}/pi-data:/root/.pi
      - ${PI_WEB_HOME:-$HOME/pi-web}/pi-projects:/projects
      - ${PI_WEB_HOME:-$HOME/pi-web}/pi-sessions:/sessions
      - ${PI_WEB_HOME:-$HOME/pi-web}/pi-appdata:/app/.data
      - ${PI_WEB_HOME:-$HOME/pi-web}/pi-unipi:/root/.unipi
    environment:
      - ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
      - WS_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
      - PI_CACHE_RETENTION=long
      - NO_PROXY=localhost,127.0.0.1,::1
      - no_proxy=localhost,127.0.0.1,::1
    restart: unless-stopped
    logging: { driver: json-file, options: { max-size: "10m", max-file: "5" } }
```

```bash
docker compose -f pi-web-wsl.yml pull
docker compose -f pi-web-wsl.yml up -d
```

Ouvrir **http://localhost:3000**. Mise à jour : `docker compose -f pi-web-wsl.yml
pull && docker compose -f pi-web-wsl.yml up -d` (aucun `git pull`, aucun
`--build`). Le tag du snippet est le défaut `:test` (dernière CI de `main`, qui
bouge à chaque push) : pour figer, épingler `ghcr.io/grokuku/pi-web:sha-<7>` —
`:latest` n'apparaîtra qu'après une release.

Origines explicites : en mode host Pi-Web écoute sur toutes les interfaces ; avec
`*`, l'API serait ouverte sans authentification à tout le réseau (SEC-I04). Sous
Unraid, utiliser `docker-compose.yml` avec les volumes `/mnt/user/appdata-ssd/...`.
Modèles du gateway : `docs/gateway-entreprise.md` (OpenAI-compatible, URL
`http://127.0.0.1:4000/v1`, clé `sk-local-gateway`).

## Dépannage

| Symptôme | Piste |
|---|---|
| `Cannot connect to the Docker daemon` | `sudo systemctl start docker` ; systemd actif ? (`ps -p 1 -o comm=`) |
| `permission denied … docker.sock` | rouvrir le terminal Ubuntu après l'ajout au groupe `docker` |
| Gateway injoignable depuis WSL | AiGateway lancé côté Windows ? `wslinfo --networking-mode` = `mirrored` ? |
| `localhost:3000` muet | conteneur démarré ? (`docker ps`) ; mode mirrored actif ? |
| Pi-Web s'arrête seul (`SIGTERM`), Ubuntu « Stopped » | arrêt sur inactivité : `instanceIdleTimeout=-1` / `vmIdleTimeout=-1` (§2) |
| Gateway en `502`, page « McAfee Web Gateway » | proxy hérité de Windows : `NO_PROXY` (§5) |
| `ancestry component validation failed (errno 17)` | `sudo chown -R root:root ~/pi-web/pi-*` puis `docker restart pi-web` |
| Conteneur absent après `docker stop` | `unless-stopped` ne relance pas un arrêt manuel : `docker start pi-web` |
