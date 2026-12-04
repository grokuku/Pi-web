#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════
# Préparation d'une distribution Ubuntu WSL2 pour Pi-Web (cf. docs/wsl.md).
#
# Installe Docker Engine (dépôt officiel docker.com — PAS Docker Desktop),
# crée les dossiers de données et vérifie l'accès au gateway LLM Windows.
# Idempotent : peut être relancé sans risque.
#
# Usage (dans Ubuntu WSL) :
#   bash /mnt/c/Code/Pi-web/scripts/wsl/setup.sh
# Variables optionnelles :
#   PI_WEB_HOME  dossier des données persistantes (défaut ~/pi-web)
#   PI_WEB_SRC   dépôt Windows à cloner (défaut /mnt/c/Code/Pi-web)
#   PI_WEB_REPO  clone Linux de travail   (défaut ~/Pi-web)
#   GATEWAY_URL  gateway LLM              (défaut http://127.0.0.1:4000)
# ══════════════════════════════════════════════════════════════════════
set -euo pipefail

PI_WEB_HOME="${PI_WEB_HOME:-$HOME/pi-web}"
PI_WEB_SRC="${PI_WEB_SRC:-/mnt/c/Code/Pi-web}"
PI_WEB_REPO="${PI_WEB_REPO:-$HOME/Pi-web}"
GATEWAY_URL="${GATEWAY_URL:-http://127.0.0.1:4000}"

step() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m⚠\033[0m %s\n' "$*"; }
die()  { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

# ── 0. Garde-fous ─────────────────────────────────────────────────────
step "Vérification de l'environnement"
grep -qi microsoft /proc/version 2>/dev/null || die "Ce script doit tourner dans WSL."
. /etc/os-release
[ "${ID:-}" = "ubuntu" ] || die "Distribution non supportée : ${ID:-?} (Ubuntu attendu)."
[ "$(id -u)" -ne 0 ] || die "Lancer en utilisateur normal (sudo sera demandé au besoin)."
ok "Ubuntu ${VERSION_ID:-?} sous WSL"

# systemd : nécessaire pour que le démon Docker démarre tout seul.
if [ "$(ps -p 1 -o comm= 2>/dev/null)" != "systemd" ]; then
  if ! grep -qs '^\s*systemd\s*=\s*true' /etc/wsl.conf; then
    printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf >/dev/null
  fi
  die "systemd vient d'être activé dans /etc/wsl.conf. Depuis Windows : « wsl --shutdown », rouvrir Ubuntu, puis relancer ce script."
fi
ok "systemd actif"

# Réseau « mirrored » : sans lui, 127.0.0.1 ne joint pas le gateway Windows.
# `wslinfo` (WSL ≥ 2.0) donne le mode exact ; sinon heuristique : en NAT, la
# seule IPv4 non-loopback est dans 172.16.0.0/12.
net_mode="$(wslinfo --networking-mode 2>/dev/null || true)"
if [ -z "$net_mode" ]; then
  if ip -4 -o addr show scope global 2>/dev/null | grep -qvE 'inet 172\.(1[6-9]|2[0-9]|3[01])\.'; then
    net_mode="mirrored?"
  else
    net_mode="nat?"
  fi
fi
case "$net_mode" in
  mirrored*) ok "Réseau WSL : $net_mode" ;;
  *) warn "Réseau WSL : $net_mode — attendu « mirrored » : vérifier %USERPROFILE%\\.wslconfig puis « wsl --shutdown »." ;;
esac

# ── 1. Docker Engine ──────────────────────────────────────────────────
step "Docker Engine"
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  ok "Déjà installé : $(docker --version)"
else
  # Procédure officielle https://docs.docker.com/engine/install/ubuntu/
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl git
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  ok "Installé : $(docker --version)"
fi
# sudo seulement si nécessaire : une relance sur une install déjà prête ne
# demande pas de mot de passe.
if ! systemctl is-enabled --quiet docker 2>/dev/null || ! systemctl is-active --quiet docker; then
  sudo systemctl enable --now docker >/dev/null 2>&1 || true
fi
systemctl is-active --quiet docker && ok "Démon Docker actif" || die "Le démon Docker ne démarre pas (journalctl -u docker)."

if id -nG "$USER" | grep -qw docker; then
  ok "Utilisateur $USER dans le groupe docker"
else
  sudo usermod -aG docker "$USER"
  warn "Ajouté au groupe docker : fermer et rouvrir le terminal Ubuntu pour l'appliquer."
fi

# ── 2. Dossiers de données (volumes du compose WSL) ───────────────────
step "Dossiers de données : $PI_WEB_HOME"
# Propriétaire ROOT obligatoire (comme les dossiers créés par Docker sur
# Unraid) : le conteneur tourne en root et CBM refuse un cache dont un
# ancêtre appartient à un autre utilisateur (« ancestry component validation
# failed (errno 17) » → indexation impossible). sudo seulement si nécessaire.
mkdir -p "$PI_WEB_HOME"   # dossier parent : reste à l'utilisateur
for d in pi-data pi-projects pi-sessions pi-appdata pi-unipi; do
  p="$PI_WEB_HOME/$d"
  if [ ! -d "$p" ]; then
    sudo install -d -m 755 -o root -g root "$p"
  elif [ "$(stat -c %u "$p")" != "0" ]; then
    sudo chown -R root:root "$p"
  fi
done
ok "pi-data, pi-projects, pi-sessions, pi-appdata, pi-unipi (propriétaire root)"

# ── 3. Clone Linux du dépôt ───────────────────────────────────────────
# On ne construit PAS depuis /mnt/c : la copie Windows est en CRLF
# (core.autocrlf=true → entrypoint.sh cassé dans le conteneur) et le
# système de fichiers /mnt/c est lent. Le clone part du dépôt Windows
# local : aucun identifiant nécessaire ; seuls les commits sont repris.
step "Dépôt de travail : $PI_WEB_REPO"
command -v git >/dev/null 2>&1 || sudo apt-get install -y git
if [ -d "$PI_WEB_REPO/.git" ]; then
  ok "Déjà cloné (mise à jour : cd $PI_WEB_REPO && git pull)"
elif [ -d "$PI_WEB_SRC/.git" ]; then
  git -c safe.directory='*' clone "$PI_WEB_SRC" "$PI_WEB_REPO"
  ok "Cloné depuis $PI_WEB_SRC"
else
  warn "Dépôt source introuvable ($PI_WEB_SRC) : cloner Pi-Web manuellement dans $PI_WEB_REPO."
fi

# ── 4. Proxy d'entreprise ─────────────────────────────────────────────
# WSL reprend le proxy HTTP de Windows (HTTP_PROXY…) SANS exception pour la
# boucle locale : les appels à 127.0.0.1:4000 partent alors vers le proxy,
# qui répond 502 (mesuré : Skyhigh « 502 cannotconnect »). On ajoute donc
# localhost à NO_PROXY dans ~/.bashrc (bloc unique, ajouté une seule fois).
step "Proxy HTTP"
if [ -n "${HTTP_PROXY:-${http_proxy:-${HTTPS_PROXY:-${https_proxy:-}}}}" ]; then
  if grep -qs '# >>> pi-web no_proxy >>>' "$HOME/.bashrc"; then
    ok "NO_PROXY déjà configuré dans ~/.bashrc"
  else
    cat >> "$HOME/.bashrc" <<'EOF'
# >>> pi-web no_proxy >>>
# La boucle locale (gateway LLM, Pi-Web) ne doit jamais passer par le proxy.
export NO_PROXY="${NO_PROXY:+$NO_PROXY,}localhost,127.0.0.1,::1"
export no_proxy="$NO_PROXY"
# <<< pi-web no_proxy <<<
EOF
    ok "NO_PROXY ajouté à ~/.bashrc (rouvrir le terminal pour l'appliquer)"
  fi
else
  ok "Aucun proxy détecté"
fi

# ── 5. Gateway LLM ────────────────────────────────────────────────────
# --noproxy : test DIRECT, indépendant de l'état de NO_PROXY dans ce shell.
step "Gateway LLM : $GATEWAY_URL"
if curl --noproxy '*' -fsS -m 5 "$GATEWAY_URL/health" >/dev/null 2>&1; then
  n=$(curl --noproxy '*' -fsS -m 10 "$GATEWAY_URL/v1/models" 2>/dev/null | grep -o '"id"' | wc -l || true)
  ok "Joignable (${n:-?} modèles listés)"
else
  warn "Injoignable : AiGateway lancé côté Windows ? réseau mirrored actif ?"
fi

step "Terminé"
cat <<EOF
  Lancer Pi-Web :
    cd $PI_WEB_REPO && docker compose -f docker-compose.wsl.yml up -d --build
  Puis ouvrir http://localhost:3000 et ajouter le fournisseur
  OpenAI-compatible $GATEWAY_URL/v1 (cf. docs/gateway-entreprise.md).
EOF
