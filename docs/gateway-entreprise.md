# Brancher Pi-Web sur un gateway LLM d'entreprise local

Cas visé : l'entreprise fournit un **proxy LLM local** (ex. AiGateway, port
`4000`) qui gère lui-même l'authentification vers le fournisseur (Databricks,
Azure…). Pi-Web n'a alors **aucun secret** à stocker : il parle au gateway en
HTTP local, au format compatible OpenAI.

## Ce qui a été mesuré (AiGateway 0.30, 2026-12-04)

- Une seule URL de base : `http://127.0.0.1:4000/v1`.
- Pas d'authentification locale (pas de secret partagé) : le jeton
  `sk-local-gateway` est une valeur fictive, acceptée telle quelle.
- `POST /v1/chat/completions` sert **toutes** les familles (Claude, GPT, GLM,
  Kimi, DeepSeek…) : le gateway traduit lui-même. Les appels d'outils
  fonctionnent (testé avec le CLI Pi 1.4.0).
- `GET /v1/models` expose `display_name`, `context_length`,
  `max_completion_tokens`, `input_modalities` et
  `capabilities: { tools, vision, reasoning }` — lus par le scan de Pi-Web.
- La liste n'est pas toujours complète (les modèles Claude en étaient absents
  lors d'un premier relevé) → utiliser l'**ajout manuel** par identifiant.

## Configuration dans Pi-Web

1. Paramètres → Bibliothèque de modèles → **FOURNISSEURS** → **AJOUTER UN FOURNISSEUR** :
   - type **OpenAI-compatible** ;
   - URL : `http://127.0.0.1:4000/v1` (voir WSL ci-dessous) ;
   - clé API : `sk-local-gateway` (ou vide).
2. Onglet **MODÈLES** → **Mettre à jour** : les modèles listés apparaissent
   avec leur vraie fenêtre de contexte et leur plafond de sortie.
3. Modèle absent de la liste : champ **Ajout manuel** sous les colonnes, saisir
   l'identifiant exact (ex. `databricks-claude-sonnet-5-5`). Capacités déduites
   du nom, modifiables ensuite via l'édition du modèle.

Le test de connexion accepte les adresses loopback/privées pour le type
OpenAI-compatible (`routes/providers.ts`), pas de réglage supplémentaire.

## Pi-Web dans WSL2, gateway sous Windows

Le gateway tourne côté Windows. Deux options :

- **Recommandé — réseau « mirrored »** : dans `%USERPROFILE%\.wslconfig` :
  ```ini
  [wsl2]
  networkingMode=mirrored
  ```
  puis `wsl --shutdown`. `127.0.0.1:4000` est alors joignable tel quel depuis WSL.
- **Mode NAT (défaut)** : utiliser l'IP de l'hôte Windows vue depuis WSL
  (`ip route show default | awk '{print $3}'`). AiGateway crée une règle de
  pare-feu « AiGateway WSL allow » (TCP 4000 depuis `172.16.0.0/12`).

Penser à exclure l'adresse du gateway d'un éventuel proxy HTTP d'entreprise
(`NO_PROXY=localhost,127.0.0.1`).

Installation complète sous Windows (WSL + Docker Engine, sans Docker
Desktop) : `docs/wsl.md`. Pi-Web reste exécuté **dans Docker** (le code suppose
les chemins du conteneur : `/app`, `/projects`, `entrypoint.sh`).
