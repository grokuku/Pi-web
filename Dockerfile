# ══════════════════════════════════════════════════════════════════════
# Pi-Web — image AUTOPORTANTE (multi-étages)
#
#   deps    → npm ci backend + frontend
#   build   → typecheck extensions + tsc (backend) + tsc -b/vite (frontend)
#   runtime → node_modules ET dist DÉJÀ CONSTRUITS
#
# Conséquence : entrypoint.sh ne fait PLUS `npm install` ni `npm run build`
# au démarrage. Le conteneur démarre sur un code compilé, identique pour
# tous les hôtes (plus de dérive « ça compile chez moi »), et un `docker
# pull` ne redéclenche aucune installation réseau.
#
# Le binaire codebase-memory-mcp (CBM) est lui aussi EMBARQUÉ (étape `runtime`,
# /opt/cbm/bin, version épinglée + sha256) : plus aucun téléchargement au
# démarrage. Ses DONNÉES (CBM_CACHE_DIR) restent sur le volume /app/.data.
#
# CE QUI EST INCHANGÉ (comportement production strictement identique) :
#   • root, `ENV HOME=/root` (Chromium en root exige --no-sandbox, et
#     node-pty / le terminal / le binaire CBM supposent cet utilisateur) ;
#   • port 3000, `EXPOSE 3000`, aucun `HEALTHCHECK` (décision séparée) ;
#   • aucun `CMD` — `ENTRYPOINT ["./entrypoint.sh"]` seul ;
#   • mêmes chemins montés en volumes (/root/.pi, /projects, /sessions,
#     /app/.data, /root/.unipi) ;
#   • toolchain Go épinglée présente à l'exécution (compilation croisée de
#     l'agent d'exécution Yuki depuis ce conteneur).
#
# Le pré-téléchargement de l'image de base (3 tentatives) est fait par les
# workflows AVANT le build ; ce Dockerfile reste utilisable seul.
# ══════════════════════════════════════════════════════════════════════
ARG BASE_IMAGE=mirror.gcr.io/library/node:22-slim

# ──────────────────────────────────────────────────────────────────────
# ÉTAGE 1 — deps : dépendances uniquement (couche cache maximale)
# ──────────────────────────────────────────────────────────────────────
# Miroir Google `mirror.gcr.io` (contournement des quotas de pulls ANONYMES,
# qui sont comptés PAR IP et partagés par les runners GitHub : Docker Hub
# répond « 429 toomanyrequests » et public.ecr.aws « toomanyrequests: Data
# limit exceeded »). Contenu STRICTEMENT identique au tag
# docker.io/library/node:22-slim — seule la provenance change.
FROM ${BASE_IMAGE} AS deps

# node-pty et better-sqlite3 sont des modules NATIFS : ils compilent ici
# (node-gyp → python3 + build-essential) et sont ensuite copiés tels quel
# dans `runtime`, qui a donc la MÊME base glibc. Pas de recompilation.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential python3 ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Les manifests AVANT les sources : une modification de code n'invalide pas
# l'installation des dépendances.
COPY backend/package.json        ./backend/package.json
COPY backend/package-lock.json   ./backend/package-lock.json
COPY frontend/package.json       ./frontend/package.json
COPY frontend/package-lock.json  ./frontend/package-lock.json

# `npm ci` (et non `npm install`) : install STRICTEMENT conforme au lockfile,
# donc reproductible et cohérent avec ce que teste la CI.
RUN cd backend  && npm ci --no-audit --no-fund \
 && cd ../frontend && npm ci --no-audit --no-fund

# ──────────────────────────────────────────────────────────────────────
# ÉTAGE 2 — build : compilation réelle (backend + frontend + extensions)
# ──────────────────────────────────────────────────────────────────────
FROM deps AS build

WORKDIR /app

COPY VERSION ./VERSION
COPY backend/ ./backend/
COPY frontend/ ./frontend/
COPY extensions/ ./extensions/
COPY skills/ ./skills/

# Aligne la version des deux package.json sur VERSION (source unique), comme
# le faisait l'entrypoint au boot : l'image publiée porte donc directement la
# bonne version, sans attendre le premier démarrage.
RUN node -e "const fs=require('fs');const v=fs.readFileSync('/app/VERSION','utf8').trim();['/app/backend/package.json','/app/frontend/package.json'].forEach(f=>{const p=JSON.parse(fs.readFileSync(f,'utf8'));p.version=v;fs.writeFileSync(f,JSON.stringify(p,null,2)+'\n');});console.log('[build] version synced:',v);"

# Contrôle de types des extensions maison (extensions/*/index.ts ne sont pas
# compilées par le build backend).
RUN cd backend && npm run typecheck:extensions

# backend : `tsc` → dist/ (aucun script annexe à copier)
RUN cd backend && npm run build

# frontend : `tsc -b && vite build` → frontend/dist (servi sur `/`)
RUN cd frontend && npm run build

# Garde-fou de build : si l'un des artefacts manque, on échoue ICI et non au
# démarrage du conteneur en production.
RUN test -f /app/backend/dist/index.js \
 && test -f /app/frontend/dist/index.html \
 && echo "[build] artefacts OK"

# ──────────────────────────────────────────────────────────────────────
# ÉTAGE 3 — runtime : ce qui tourne réellement
# ──────────────────────────────────────────────────────────────────────
FROM ${BASE_IMAGE} AS runtime

# ─── System packages (light) ─────────────────────────────────────────────
# --no-install-recommends : cohérent avec le bloc Chromium ci-dessous (on ne
# mesure pas le gain ici). COROLLAIRE À NE PAS PERDRE DE VUE : plus aucun paquet
# « Recommends » n'accompagne les paquets listés — tout ce dont l'image a besoin
# doit donc être nommé ICI.
# ca-certificates : EXPLICITE et INDISPENSABLE. L'image node:22-slim ne le
# fournit PAS (le Dockerfile officiel de Node installe ca-certificates/curl/
# wget puis les purge par `apt-get purge -y --auto-remove`) et sur Debian
# `curl`, `git` et `openssh-client` ne le portent qu'en Recommends. Sans lui,
# `curl` meurt en 77 (CURLE_SSL_CACERT_BADFILE) sur le PREMIER téléchargement
# TLS de l'étage (tarball Go, puis archive CBM) : ce bloc doit donc précéder
# ces deux RUN. Versions non épinglées : la base est déjà figée par BASE_IMAGE.
# bubblewrap : bac à sable de l'isolation disque du LLM (outil `bash` confiné +
# garde-fou des outils fichiers — cf. backend/src/utils/isolation.ts).
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    bubblewrap \
    git curl openssh-client \
    nano mc procps \
    build-essential python3 \
    cifs-utils \
    && rm -rf /var/lib/apt/lists/*

# ─── Chromium (headless screenshots — extensions/web-screenshot) ─────────
# Bloc isolé du bloc "light" ci-dessus pour préserver son cache de couche.
# --no-install-recommends : deps headless fournies en Depends du paquet
# chromium (libnss3, libgbm1, ...) — ~300 Mo acceptés.
# fonts-liberation : police minimale pour un rendu texte correct des captures.
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

# ─── Toolchain Go (compilation croisée de l'agent d'exécution — Lot 4 Yuki) ───
# L'agent d'exécution de Yuki (Lot 4) est un programme Go à compiler pour Linux
# et Windows (amd64/arm64) DANS ce conteneur. Installé à la volée, Go ne vivrait
# que dans la couche d'écriture ÉPHÉMÈRE du conteneur (/usr/local/go sur /) et
# disparaîtrait à chaque `docker compose up --build` — il DOIT donc être dans
# l'image. Tarball de la distribution OFFICIELLE go.dev/dl (aucun dépôt tiers,
# aucune clé APT). Épinglé par version ET par sha256 (règle maison : jamais de
# `latest`) : le sha256 du fichier est vérifié AVANT extraction, donc toute
# altération du binaire fait échouer le build. `curl` est fourni par le bloc
# « System packages » ci-dessus, `sha256sum` par coreutils (base Debian slim).
ARG GO_VERSION=1.27.1
ARG GO_SHA256=63d339f0da5ab53635a56f2490a7984dfe12dfcff22ad749f63edaf590168445
RUN curl -fsSL -o /tmp/go.tgz "https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz" \
 && echo "${GO_SHA256}  /tmp/go.tgz" | sha256sum -c - \
 && tar -C /usr/local -xzf /tmp/go.tgz && rm /tmp/go.tgz \
 && ln -sf /usr/local/go/bin/go    /usr/local/bin/go \
 && ln -sf /usr/local/go/bin/gofmt /usr/local/bin/gofmt \
 && go version

RUN mkdir -p /projects /sessions /mnt/smb && \
    git config --system --add safe.directory '*'

# ─── codebase-memory-mcp (CBM) — EMBARQUÉ DANS L'IMAGE ────────────────────
# CBM fait partie intégrante de Pi-Web (tools cbm_* de l'agent + graphe 3D servis
# par le backend) : il est livré PAR L'IMAGE, à version FIGÉE, et non plus
# téléchargé au démarrage du conteneur (l'ancien `install.sh` de `main` prenait
# la dernière release, donc chaque redémarrage pouvait changer de version).
#
# ⚠ EMPLACEMENT : /opt/cbm/bin, HORS du volume `pi-appdata:/app/.data` monté par
# docker-compose.yml. Tout ce qui serait écrit sous /app/.data dans l'image
# serait MASQUÉ par le volume au démarrage → un binaire livré là serait
# invisible. L'ancien emplacement (/app/.data/bin) est donc abandonné ; les
# DONNÉES du graphe (`CBM_CACHE_DIR`) restent, elles, sur le volume.
#
# ⚠ VERSION : 0.11.0 — la version de PRODUCTION (mesurée), pas 0.12.x dont le
# CHANGELOG annonce des ruptures qui touchent exactement ce dont Pi-Web dépend
# (noms qualifiés, requêtes Cypher en dur, noms d'outils). Monter de version =
# changer CES DEUX LIGNES (CBM_VERSION + CBM_SHA256) puis reconstruire l'image :
# c'est le SEUL endroit à modifier.
#
# ⚠ ASSET : `-portable` = la variante que `install.sh` choisit pour linux (elle
# embarque le binaire `--ui`, nécessaire au graphe 3D) ; le tag `ui-` porte le
# même contenu (sha256 identique dans checksums.txt).
#
# ⚠ INTÉGRITÉ : sha256 vérifié AVANT extraction (somme publiée dans
# `checksums.txt` de la release). Toute altération de l'archive fait échouer le
# build. `--version` en fin de bloc : garde-fou, un binaire non exécutable casse
# le build ICI et pas au démarrage en production.
ARG CBM_VERSION=0.11.0
ARG CBM_SHA256=1f9e8293eb2bc5c05cfa27a7e8fc033da6d729ffad525ccfcdaa3fd606306683
RUN curl -fsSL -o /tmp/cbm.tgz \
      "https://github.com/DeusData/codebase-memory-mcp/releases/download/v${CBM_VERSION}/codebase-memory-mcp-linux-amd64-portable.tar.gz" \
 && echo "${CBM_SHA256}  /tmp/cbm.tgz" | sha256sum -c - \
 && mkdir -p /opt/cbm/bin \
 && tar -C /opt/cbm/bin -xzf /tmp/cbm.tgz codebase-memory-mcp \
 && chmod +x /opt/cbm/bin/codebase-memory-mcp \
 && rm -f /tmp/cbm.tgz \
 && /opt/cbm/bin/codebase-memory-mcp --version

# Chemin par défaut lu par le backend (backend/src/pi/cbm-bin.ts) et par
# l'extension codebase-memory. Une valeur fournie par l'environnement (compose)
# PREND LE DESSUS : l'entrypoint n'écrase jamais un CBM_BIN_PATH existant.
ENV CBM_BIN_PATH=/opt/cbm/bin/codebase-memory-mcp

# ─── Clang 16 + lld — requis par Blood pour compiler en NATIF ─────────────
# Blood exige Clang 16+ (`$BLOOD_CC`) pour `blood build` / `blood run` : le
# compilateur émet de l'IR LLVM puis appelle clang (et `ld.lld` pour l'édition
# de liens). `blood test --engine vm` tourne SANS clang, mais pas `blood run`.
# L'image n'a que gcc (build-essential, bloc « light ») et le Debian bookworm
# de la base ne propose que clang-14 par défaut → on installe clang-16 + lld-16
# NOMMÉMENT (paquets de bookworm main, aucune source tierce, aucune clé APT),
# puis on expose les noms attendus (`clang`, `lld`, `ld.lld`, `wasm-ld`) dans
# /usr/local/bin (déjà en tête du PATH, y compris dans le bac à sable).
# `--no-install-recommends` : contrat du fichier, maintenu.
RUN apt-get update && apt-get install -y --no-install-recommends \
        clang-16 \
        lld-16 \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/clang-16   /usr/local/bin/clang \
    && ln -sf /usr/bin/lld-16     /usr/local/bin/lld \
    && ln -sf /usr/bin/ld.lld-16  /usr/local/bin/ld.lld \
    && ln -sf /usr/bin/wasm-ld-16 /usr/local/bin/wasm-ld \
    && clang --version

# ─── Blood (anomalyco/blood) — EMBARQUÉ DANS L'IMAGE ─────────────────────
# Blood est un langage PRÉ-ALPHA (pas de compatibilité ascendante avant 1.0) :
# il est livré PAR L'IMAGE, à version FIGÉE, pour que l'agent puisse écrire,
# compiler (`blood check` / `blood build`) et lancer (`blood run`) un programme
# `.blood` depuis le bac à sable (outil bash).
#
# ⚠ EMPLACEMENT : /opt/blood — lisible et exécutable dans `bwrap` (`--ro-bind / /`),
# et HORS volume. Surtout PAS sous `$HOME` : dans le bac à sable le home est un
# tmpfs VIDE (isolation.ts) → un binaire livré là serait perdu à chaque appel.
#
# ⚠ ARBORESCENCE : celle de l'installateur officiel (tools/install/install.sh) —
#   toolchains/v<ver>/{blood,blood-dev,std-store/,share/}
#   default -> toolchains/v<ver>   ·   bin/blood -> ../default/blood
# Le binaire résout son `std-store` en SUIVANT ses liens symboliques (vérifié),
# d'où le lien final dans /usr/local/bin comme pour Go.
#
# ⚠ UPGRADE = UNE SEULE VALEUR À CHANGER : BLOOD_VERSION ci-dessous, ou le champ
# `blood_version` du workflow_dispatch de ci.yml (aucun fichier à éditer).
# AUCUNE somme à recopier à la main : le `SHA256SUMS.txt` de la release est
# téléchargé et vérifié AVANT extraction (nom d'asset absent, ligne en double ou
# archive altérée ⇒ le build échoue ICI). `--version` en fin de bloc : garde-fou.
#
# ⚠ PRÉ-REQUIS (README upstream) : Linux x86-64, glibc 2.27+, Clang 16+ (bloc
# ci-dessus) ; le CPU doit être Haswell / Zen ou plus récent (`BLOOD_CPU=generic`
# pour du matériel plus ancien).
ARG BLOOD_VERSION=0.0.25
RUN set -eu; \
    asset="blood-${BLOOD_VERSION}-linux-x86_64.tar.gz"; \
    url="https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}"; \
    curl -fsSL -o "/tmp/${asset}" "${url}/${asset}"; \
    curl -fsSL -o /tmp/blood-SHA256SUMS.txt "${url}/SHA256SUMS.txt"; \
    line="$(grep -E "  ${asset}\$" /tmp/blood-SHA256SUMS.txt || true)"; \
    if [ "$(printf '%s\n' "${line}" | grep -c .)" -ne 1 ]; then \
      echo "[blood] ${asset}: entrée SHA256SUMS.txt absente ou ambiguë" >&2; exit 1; \
    fi; \
    (cd /tmp && printf '%s\n' "${line}" | sha256sum -c -); \
    tc="/opt/blood/toolchains/v${BLOOD_VERSION}"; \
    mkdir -p "${tc}" /opt/blood/bin; \
    tar -C "${tc}" -xzf "/tmp/${asset}"; \
    test -x "${tc}/blood"; \
    test -s "${tc}/std-store/sysroot.k2"; \
    if [ -f "${tc}/blood-dev" ]; then ln -sfn ../default/blood-dev /opt/blood/bin/blood-dev; fi; \
    ln -sfn "toolchains/v${BLOOD_VERSION}" /opt/blood/default; \
    ln -sfn ../default/blood /opt/blood/bin/blood; \
    ln -sf /opt/blood/bin/blood /usr/local/bin/blood; \
    rm -f "/tmp/${asset}" /tmp/blood-SHA256SUMS.txt; \
    blood --version

# ── Cache Blood : /tmp dans le bac à sable = dossier PAR PROJET qui PERSISTE
# (`/tmp` du bwrap = /var/tmp/pi-web-iso/<projectId>). Sans ça, le store
# incrémental (recalculs évités) et les paquets récupérés iraient dans `$HOME`
# — un tmpfs vide refait à chaque appel : tout serait perdu à chaque commande.
# (`/var/tmp` est, lui, un tmpfs privé PAR INVOCATION : ne rien y mettre.)
ENV BLOOD_DB=/tmp/.blood-db
ENV BLOOD_PKG_CACHE=/tmp/.blood-pkgs
# Le compilateur installé est le SEUL outil de l'image : on ignore un éventuel
# « pin » de version du projet (`BLOOD_TOOLCHAIN=local`), sinon Blood essaierait
# de télécharger un autre compilateur au milieu de l'appel.
ENV BLOOD_TOOLCHAIN=local

# ─── Python : pytest (étape `pytest` du buildfarm) ───────────────────────
# `python3` est déjà là (bloc « light », dépendance de build-essential), mais
# NI pytest NI pip : la commande `python3 -m pytest -q` émise par la détection
# du buildfarm (backend/src/pi/buildfarm.ts) échouait donc toujours
# (« No module named pytest » ⇒ verdict ROUGE) sur un projet Python.
# `python3-pytest` : paquet de bookworm main, aucune source tierce, aucune clé
# APT. `python3-pip` : pour qu'un projet qui en a besoin trouve `pip3` (attention
# PEP 668 : sur Debian 12 un `pip3 install` global exige
# `--break-system-packages`, préférer `pip3 install --user` ou un venv).
# Bloc SÉPARÉ et placé APRÈS les blocs Go/CBM/Chromium/Clang/Blood : les
# couches déjà construites (téléchargements) restent en cache, seuls les COPY
# finaux sont rejoués. `--no-install-recommends` : contrat du fichier, maintenu.
RUN apt-get update && apt-get install -y --no-install-recommends \
        python3-pytest \
        python3-pip \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m pytest --version

# ─── Java 21 + SDK Android (étape `./gradlew test` du buildfarm) ──────────
# Pourquoi : pour un projet Android/Gradle, la détection du buildfarm
# (backend/src/pi/buildfarm.ts) émet `chmod +x gradlew && ./gradlew test
# --console=plain` — il faut donc un JDK ET un SDK Android DANS l'image.
#
# JDK 21 : bookworm (`main`) ne propose QUE openjdk-17, et l'index
# `bookworm-backports/main` du 2026-12-30 ne contient aucun `openjdk-2x`.
# On prend donc le tarball Adoptium Temurin 21 (vérifié par SHA256 puis
# `java -version`) : AUCUN dépôt APT tiers, aucune clé APT — même patron que
# le bloc Blood ci-dessus.
#
# SDK Android : cmdline-tools officiels de Google → `sdkmanager --licenses`
# (OBLIGATOIRE : sans licences acceptées, AGP refuse de compiler) →
# platform-tools + plateforme android-36 + build-tools 36.0.0 (versions
# présentes dans le dépôt Google le 2026-12-30).
# ⚠️ Dans le bac à sable le système de fichiers est monté en LECTURE SEULE
# (`/opt` compris) : une plateforme absente de l'image ne peut PAS être
# téléchargée pendant un autotest ⇒ un projet dont le `compileSdk` n'est pas
# installé ici échouera (ajouter la plateforme à ce bloc).
# `--no-install-recommends` : contrat du fichier, maintenu (`unzip` est requis
# par sdkmanager pour décompresser les paquets du SDK).
ARG TEMURIN_RELEASE=jdk-21.0.13.1+2
ARG TEMURIN_FILE=OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz
ARG TEMURIN_SHA256=bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e
ARG ANDROID_CMDLINE_TOOLS=17093898
ARG ANDROID_PLATFORM=android-36
ARG ANDROID_BUILD_TOOLS=36.0.0
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends unzip; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /opt/java; \
    curl -fsSL -o /tmp/jdk.tar.gz "https://github.com/adoptium/temurin21-binaries/releases/download/${TEMURIN_RELEASE}/${TEMURIN_FILE}"; \
    echo "${TEMURIN_SHA256}  /tmp/jdk.tar.gz" | sha256sum -c -; \
    tar -C /opt/java -xzf /tmp/jdk.tar.gz; \
    rm -f /tmp/jdk.tar.gz; \
    ln -sfn "/opt/java/${TEMURIN_RELEASE}" /opt/java/openjdk; \
    /opt/java/openjdk/bin/java -version; \
    mkdir -p /opt/android-sdk/cmdline-tools; \
    curl -fsSL -o /tmp/cmdline-tools.zip "https://dl.google.com/android/repository/commandlinetools-linux-${ANDROID_CMDLINE_TOOLS}_latest.zip"; \
    mkdir -p /tmp/cmdline-tools-unpack; \
    unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-tools-unpack; \
    rm -f /tmp/cmdline-tools.zip; \
    mv /tmp/cmdline-tools-unpack/cmdline-tools /opt/android-sdk/cmdline-tools/latest; \
    rm -rf /tmp/cmdline-tools-unpack; \
    export JAVA_HOME=/opt/java/openjdk; \
    export ANDROID_HOME=/opt/android-sdk; \
    yes | /opt/android-sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/opt/android-sdk --licenses > /dev/null; \
    /opt/android-sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/opt/android-sdk \
        --install "platform-tools" "platforms;${ANDROID_PLATFORM}" "build-tools;${ANDROID_BUILD_TOOLS}"; \
    rm -rf /opt/android-sdk/.tmp /opt/android-sdk/.downloadIntermediates /tmp/.android; \
    test -x /opt/android-sdk/platform-tools/adb; \
    test -d "/opt/android-sdk/platforms/${ANDROID_PLATFORM}"; \
    test -x "/opt/android-sdk/build-tools/${ANDROID_BUILD_TOOLS}/aapt2"; \
    ls /opt/android-sdk/licenses

ENV JAVA_HOME=/opt/java/openjdk
ENV ANDROID_HOME=/opt/android-sdk
ENV ANDROID_SDK_ROOT=/opt/android-sdk
# Caches Gradle / Android : `/tmp` du bac à sable = dossier PAR PROJET qui
# PERSISTE (`/tmp` du bwrap = /var/tmp/pi-web-iso/<projectId>) — même raison
# que BLOOD_DB. Dans `$HOME` (tmpfs vide refait à chaque appel) les
# dépendances seraient re-téléchargées à CHAQUE autotest.
ENV GRADLE_USER_HOME=/tmp/.gradle
ENV ANDROID_USER_HOME=/tmp/.android
# PATH : java/javac + outils du SDK (sdkmanager, adb), pour le `bash -c` du
# buildfarm comme pour l'agent.
ENV PATH=/opt/java/openjdk/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:${PATH}

WORKDIR /app

COPY VERSION ./VERSION
COPY entrypoint.sh ./
RUN chmod +x entrypoint.sh

# ─── Artefacts DÉJÀ CONSTRUITS (plus aucun npm install/build à l'exécution) ───
# backend : package.json + node_modules (dont node-pty compilé dans `deps`) +
#           dist/ + sources TS (2 Mo, conservées
#           à l'identique de l'image historique).
# frontend : dist/ servi sur `/` + node_modules (outillage conservé).
COPY --from=build /app/backend  ./backend
COPY --from=build /app/frontend ./frontend

# Extensions maison chargées par le loader du SDK (chemins /app/extensions/*/index.ts)
COPY --from=build /app/extensions ./extensions

# Skills maison livrées avec Pi-Web : semées au démarrage du backend dans
# <agentDir>/skills SI ABSENTES (backend/src/pi/skills-seed.ts) — le dossier
# doit donc exister dans l'image à /app/skills (résolu depuis backend/dist/pi).
COPY --from=build /app/skills ./skills

EXPOSE 3000
ENV HOME=/root
# Binaire installé par le bloc apt chromium ci-dessus — détecté en priorité
# par extensions/web-screenshot (avant le fallback `which`).
ENV CHROMIUM_PATH=/usr/bin/chromium
ENV USAGE_DIR=/app/.data/usage

# ⚠ Aucun HEALTHCHECK : décision séparée (l'entrypoint démarre aussi un
# serveur CBM en arrière-plan ; un HEALTHCHECK sur /api/health ne dirait rien
# de l'état du reste). Le smoke test des workflows couvre la vérification.
ENTRYPOINT ["./entrypoint.sh"]
