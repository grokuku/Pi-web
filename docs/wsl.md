# Pi-Web sous Windows avec WSL2 (sans Docker Desktop)

Pi-Web tourne dans Docker **Engine** installé *dans* une distribution Ubuntu
WSL2 — pas de Docker Desktop (licence entreprise non requise : Docker Engine
est sous licence Apache 2.0). Les modèles LLM passent par le gateway local de
l'entreprise qui tourne côté Windows (cf. `docs/gateway-entreprise.md`).

```
Navigateur Windows ──► http://localhost:3000 ──► conteneur pi-web (network_mode: host)
                                                      │
                                                      └─► http://127.0.0.1:4000/v1 ──► AiGateway (Windows) ──► Databricks
```

## 1. Windows — installer WSL (une fois, droits administrateur)

Dans un **PowerShell administrateur** :

```powershell
wsl --install -d Ubuntu-24.04
```

Redémarrer si demandé, puis ouvrir « Ubuntu » et créer l'utilisateur Linux.
Si la commande est bloquée par une stratégie de l'entreprise, passer par le
support IT (fonctionnalités Windows « Sous-système Windows pour Linux » et
« Plateforme de machine virtuelle »).

## 2. Windows — réseau « mirrored » et pas d'arrêt automatique

Fichier `%USERPROFILE%\.wslconfig` :

```ini
[general]
instanceIdleTimeout=-1

[wsl2]
networkingMode=mirrored
vmIdleTimeout=-1
```

Puis `wsl --shutdown` et rouvrir Ubuntu. Contrôle depuis Ubuntu :
`wslinfo --networking-mode` → `mirrored`.

- `networkingMode=mirrored` : sans lui, `127.0.0.1` dans WSL ne désigne pas
  Windows — le gateway serait injoignable et `http://localhost:3000` ne serait
  pas forcément ouvert côté Windows.
- `instanceIdleTimeout` / `vmIdleTimeout = -1` : par défaut, WSL **arrête la
  distribution** peu après la fermeture du dernier terminal Ubuntu, même si
  Docker y tourne → Pi-Web reçoit un `SIGTERM` et s'arrête.

WSL ne démarre pas tout seul à l'ouverture de session Windows : après un
redémarrage du PC, ouvrir Ubuntu une fois (ou lancer `wsl -d Ubuntu-24.04 -- true`)
suffit — le conteneur repart grâce à `restart: unless-stopped`.

## 3. Ubuntu — préparation automatique

```bash
bash /mnt/c/Code/Pi-web/scripts/wsl/setup.sh
```

Le script (idempotent, relançable) :

- active systemd si besoin (→ `wsl --shutdown` puis relancer le script) ;
- installe Docker Engine depuis le dépôt officiel docker.com et ajoute
  l'utilisateur au groupe `docker` (→ rouvrir le terminal) ;
- crée les dossiers de données `~/pi-web/{pi-data,pi-projects,pi-sessions,pi-appdata,pi-unipi}` ;
- clone le dépôt Windows dans `~/Pi-web` ;
- vérifie que le gateway répond sur `http://127.0.0.1:4000`.

⚠ **Pourquoi un clone et pas `/mnt/c/Code/Pi-web` directement** : avec
`core.autocrlf=true`, la copie Windows a des fins de ligne CRLF —
`entrypoint.sh` échouerait dans le conteneur (`bash\r: not found`). Le clone
Linux est en LF et le build y est bien plus rapide. Il ne reprend que les
**commits** : committer côté Windows, puis `cd ~/Pi-web && git pull`.

## 4. Lancer Pi-Web

```bash
cd ~/Pi-web
docker compose -f docker-compose.wsl.yml up -d --build
docker compose -f docker-compose.wsl.yml logs -f      # suivi du démarrage
```

Ouvrir **http://localhost:3000** dans le navigateur Windows, puis configurer le
fournisseur du gateway : `docs/gateway-entreprise.md` (type OpenAI-compatible,
URL `http://127.0.0.1:4000/v1`, clé `sk-local-gateway`).

Mise à jour après de nouveaux commits :

```bash
cd ~/Pi-web && git pull && docker compose -f docker-compose.wsl.yml up -d --build
```

## Différences avec le compose Unraid (`docker-compose.yml`)

| | Unraid | WSL (`docker-compose.wsl.yml`) |
|---|---|---|
| Réseau | bridge `dockercustom`, port `3005:3000` | `network_mode: host` (port 3000) |
| Origines autorisées | `*` | `http://localhost:3000`, `http://127.0.0.1:3000` |
| `privileged` | oui (montages SMB) | non — ajouter `cap_add: [SYS_ADMIN]` si besoin de SMB |
| Données | `/mnt/user/appdata-ssd/Pi-web/data/...` | `${PI_WEB_HOME:-~/pi-web}/...` |

Origines explicites : en mode host, Pi-Web écoute sur toutes les interfaces ;
avec `*`, l'API serait ouverte sans authentification à tout le réseau
(SEC-I04). Pour un accès depuis une autre URL, l'ajouter à
`ALLOWED_ORIGINS` / `WS_ALLOWED_ORIGINS` (ou via le réglage UI « Sécurité »).

## Dépannage

| Symptôme | Piste |
|---|---|
| `Cannot connect to the Docker daemon` | `sudo systemctl start docker` ; systemd actif ? (`ps -p 1 -o comm=`) |
| `permission denied … docker.sock` | rouvrir le terminal après l'ajout au groupe `docker` |
| Gateway injoignable depuis WSL | AiGateway lancé côté Windows ? `wslinfo --networking-mode` = `mirrored` ? |
| `http://localhost:3000` ne répond pas sous Windows | conteneur démarré ? (`docker ps`) ; mode mirrored actif ? |
| `bash\r: not found` au démarrage du conteneur | build lancé depuis `/mnt/c` : utiliser le clone `~/Pi-web` |
| Pi-Web s'arrête seul (`SIGTERM` dans `docker logs`), Ubuntu « Stopped » | arrêt sur inactivité de WSL : `instanceIdleTimeout=-1` / `vmIdleTimeout=-1` (étape 2) |
| Gateway en `502` depuis Ubuntu, page « McAfee Web Gateway » | proxy hérité de Windows sans exception locale : `NO_PROXY` (ajouté à `~/.bashrc` par le script) |
| `[cbm] … ancestry component validation failed (errno 17)` | dossiers de données pas en root : `sudo chown -R root:root ~/pi-web/pi-*` puis `docker restart pi-web` |
| Conteneur absent après `docker stop` + redémarrage | `unless-stopped` ne relance pas un arrêt manuel : `docker start pi-web` |
