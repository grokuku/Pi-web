// ── Traductions françaises ─────────────────────────────
export const fr = {
  header: {
    newChat: "Nouvelle discussion",
    connected: "Connecté",
    offline: "Hors ligne",
    settings: "Paramètres",
    graph3d: "Ouvrir le graphe 3D du code",
    cbmStats: "Statistiques d'utilisation CBM",
    toggleTheme: "Basculer le thème clair/sombre",
    returnToHome: "Revenir à l'accueil",
    openSidebar: "Ouvrir la barre latérale",
    closeSidebar: "Fermer la barre latérale",
    resizeSidebar: "Redimensionner la barre latérale",
    hidePanel: (label: string) => `Masquer ${label}`,
    showPanel: (label: string) => `Afficher ${label}`,
    standaloneTitle: (panel: string) => `PI-WEB AUTONOME - ${panel}`,
    closeStandalone: "Fermer ✕",
    closeRestore: "Fermer et restaurer dans la fenêtre principale",
    preview: "Ouvrir l'aperçu",
    previewDisabled: "Aucun aperçu disponible",
    previewLabel: "APERÇU",
    // Badge d'en-tête : nombre de projets qui streament en arrière-plan.
    bgStreaming: (n: number) => `${n} en arrière-plan`,
    // Libellés des FAMILLES du header : les panneaux (PI/TERM/FILES/SKILLS)
    // sont groupés dans un conteneur distinct des outils (preview, CBM, stats).
    panelsGroup: "PANNEAUX",
    toolsGroup: "OUTILS",
  },
  mobileMenu: {
    label: "Plus d'actions",
    panels: "PANNEAUX",
    mode: "MODE",
    configRouting: "⚙ Configurer le routage",
  },
  chat: {
    thinking: "Réflexion…",
    emptyTitle: "PI CODING AGENT",
    emptySubtitle: "Sélectionnez ou créez un projet pour commencer...",
    sessionActive: "Session active — tapez un message ci-dessous pour commencer",
    noModelSelected: "Aucun modèle sélectionné",
    timeoutError: "Interrompu : le modèle n'a pas répondu depuis 5 min",
    thoughtFor: (dur: string) => `a réfléchi ${dur}`,
    // ── Erreurs fournisseur + reprises automatiques (C1/C2/C4) ──
    // Un tour peut échouer N fois de suite (reprises automatiques du SDK) : le
    // fil les regroupe en UNE carte, avec la dernière erreur expliquée en clair.
    providerErrorTitle: "Erreur du fournisseur",
    providerErrorTitleAborted: "Génération interrompue",
    providerErrorTitleRequest: "Requête refusée par le fournisseur",
    providerErrorTitleUnknown: "Erreur du modèle",
    providerErrorAttempts: (n: number, from: string, to: string) =>
      n > 1 ? `${n} tentatives${from && to ? ` (de ${from} à ${to})` : ""}` : "1 tentative",
    providerErrorDetails: (n: number) => `Détail technique — ${n} tentative${n > 1 ? "s" : ""}`,
    providerErrorAttemptLabel: (n: number) => `Tentative ${n}`,
    providerErrorNoDetail: "(aucun message d'erreur)",
    providerErrorRetry: "Réessayer",
    providerErrorRetryTitle: "Renvoyer le message d'origine",
    providerErrorRetryNoMessage: "Impossible de retrouver le message d'origine à renvoyer.",
    providerRetriedOk: (n: number) =>
      `${n} tentative${n > 1 ? "s" : ""} échouée${n > 1 ? "s" : ""} avant cette réponse — voir le détail`,
    // Erreur INTERNE du fournisseur (5xx) : rien à corriger côté utilisateur.
    providerErrorMessageServer: (model: string, provider: string, ref: string) =>
      `Le modèle ${model || "sélectionné"}${provider ? ` chez ${provider}` : ""} a renvoyé une erreur interne${ref ? ` (réf. ${ref})` : ""}. C'est côté fournisseur — réessayez dans quelques minutes.`,
    providerErrorMessageOverloaded: (_model: string, provider: string) =>
      `Le service${provider ? ` ${provider}` : ""} est momentanément surchargé. Patientez quelques minutes puis réessayez — aucune action de votre côté n'est nécessaire.`,
    providerErrorMessageRateLimit: (_model: string, provider: string) =>
      `Le fournisseur${provider ? ` ${provider}` : ""} limite temporairement le nombre de requêtes. Réessayez dans une minute.`,
    providerErrorMessageTimeout: (model: string, provider: string) =>
      `Le modèle ${model || "sélectionné"}${provider ? ` (${provider})` : ""} n'a pas répondu à temps. Réessayez ou choisissez un autre modèle.`,
    providerErrorMessageAuth: (_model: string, provider: string) =>
      `Accès refusé par le fournisseur${provider ? ` ${provider}` : ""}. Vérifiez la clé ou l'abonnement de ce modèle dans les Paramètres.`,
    providerErrorMessageQuota: (_model: string, provider: string) =>
      `Quota épuisé chez le fournisseur${provider ? ` ${provider}` : ""}. Rechargez le crédit ou choisissez un autre modèle.`,
    providerErrorMessageNetwork: (_model: string, provider: string) =>
      `Connexion au fournisseur interrompue${provider ? ` (${provider})` : ""}. Vérifiez le réseau puis réessayez.`,
    providerErrorMessageAborted: () => "La génération a été interrompue avant la réponse.",
    providerErrorMessageBadRequest: (_model: string, _provider: string, _ref: string, detail: string) =>
      `Le fournisseur a refusé la requête${detail ? ` : ${detail}` : ""}.`,
    providerErrorMessageUnknown: (_model: string, _provider: string, _ref: string, detail: string) =>
      `Une erreur est survenue pendant la génération${detail ? ` : ${detail}` : ""}. Vous pouvez réessayer.`,
    // ── Bandeau de reprise automatique (C4) ──
    retryScheduled: (attempt: number, max: number, seconds: number) =>
      `Nouvelle tentative ${attempt}/${max} dans ${seconds} s…`,
    retryInProgress: (attempt: number, max: number) => `Tentative ${attempt}/${max} en cours…`,
    // ── Séparateur de journée (repère de date dans le fil) ──
    loadEarlier: (n: number) => `Charger ${n} message${n > 1 ? "s" : ""} antérieur${n > 1 ? "s" : ""}`,
    loadingEarlier: "Chargement de l'historique…",
    streaming: "⚡ STREAMING",
    response: "🤖 RÉPONSE",
    dropFiles: "DÉPOSEZ LES FICHIERS ICI",
    abort: "ABANDONNER",
    serverError: "Erreur serveur",
    send: "Envoyer",
    showAll: "Tout afficher",
    typeMessage: "Tapez votre message... (Maj+Entrée pour nouvelle ligne)",
    queueMessage: "Message en attente (diriger)...",
    steer: "⇥ Diriger",
    scrollToBottom: "Défiler vers le bas",
    fullscreen: "Plein écran",
    exitFullscreen: "Quitter le plein écran",
    attachFiles: "Joindre des fichiers",
    removeAttachment: "Retirer la pièce jointe",
    collapseTool: "Réduire l'outil",
    // ── Aperçu d'output des tool calls (streaming) ──
    toolOutput: "Sortie de l'outil",
    toolOutputChars: (chars: string) => `${chars} caractères`,
    // ── Regroupement ×N des appels d'outils identiques consécutifs ──
    toolCallGrouped: (count: number) => `${count} appels identiques consécutifs`,
    // ── Outil indisponible dans le mode courant (erreur SDK « Tool X not found ») ──
    // Famille déduite du nom : outil d'exécution → mode harness (déléguer) ;
    // « delegate » → mode code (travail direct) ; autre → générique.
    toolUnavailableExecution: (name: string) => `⚠ Outil « ${name} » indisponible en mode harness — l'orchestrateur doit déléguer`,
    toolUnavailableDelegate: (name: string) => `⚠ Outil « ${name} » indisponible en mode code — faites le travail directement`,
    toolUnavailableGeneric: (name: string) => `⚠ Outil « ${name} » indisponible dans ce mode`,
    // ── Pseudo bloc sous-agent (tool delegate, LOT 1) ──
    subAgent: "sous-agent",
    // ── LOT 2 : activité live du sous-agent ──
    subAgentActions: (n: number) => `${n} action${n > 1 ? "s" : ""}`,
    subAgentAttempt: (n: number) => `essai ${n}`,
    subAgentExtract: "(extrait)",
    subAgentCause: "cause",
    // ── Run bloqué (running sans subagent_end au-delà du seuil) ──
    subAgentStuck: "sans fin (débloqué)",
    // ── LOT 5.1 : attente d'un slot LLM (file du limiteur de concurrence) ──
    subAgentQueued: "file LLM",
    subAgentQueuedTitle: "En attente d'un slot LLM (appels simultanés limités) — le sous-agent démarrera dès qu'un slot se libère",
    // ── LOT 1 : arrêt des sous-agents (bouton par run + « tout arrêter ») ──
    subAgentStop: "Stop",
    subAgentStopTitle: "Arrêter ce sous-agent",
    subAgentStopAll: "Tout arrêter",
    subAgentStopAllTitle: "Arrêter tous les sous-agents en cours",
    // ── LOT 2 : message de résultat d'un sous-agent détaché ──
    subAgentResultLabel: "Résultat de sous-agent",
    // ── BUILDFARM : rapport d'autotest (customType buildfarm_result) ──
    buildfarmResultLabel: "Autotest buildfarm",
    buildfarmResultDuration: (s: number) => `${s} s`,
    buildfarmVerdictGreen: "vert",
    buildfarmVerdictRed: "rouge",
    buildfarmVerdictError: "erreur",
    // En-tête replié : nombre d'agents du lot, taille du corps, statuts.
    subAgentResultCount: (n: number) => `${n} sous-agents`,
    subAgentResultSize: (lines: number, chars: number) => `${lines} ligne${lines > 1 ? "s" : ""} · ${chars} caractère${chars > 1 ? "s" : ""}`,
    subAgentStatusSuccess: "succès",
    subAgentStatusError: "échec",
    subAgentStatusTimeoutInactivity: "timeout (inactivité)",
    subAgentStatusTimeoutGlobal: "timeout (global)",
    subAgentStatusAborted: "interrompu",
    subAgentStatusCancelled: "annulé par l'utilisateur",
    // ── LOT 4 : vue en colonnes des sous-agents simultanés ──
    parallelSubAgents: (n: number) => `${n} sous-agents en parallèle`,
    parallelSubAgentsOverflow: (n: number) => `défilement horizontal au-delà de ${n}`,
    // ── Bouton « copier » sur les blocs de code markdown ──
    copyCode: "Copier le code",
    copied: "Copié ✓",
    // ── Aide clavier (LOT 1) : Ctrl+T bascule le DÉTAIL D'AFFICHAGE (blocs
    // repliables), PAS la réflexion ; Shift+Tab = niveau de raisonnement (LLM).
    keyboardHints: "📎 Fichiers · Esc annuler · Ctrl+L Paramètres · Ctrl+T détail aff. · Shift+Tab réfl.±",
    // ── Lot B : robustesse temps réel (file WS + visibilité déconnexion) ──
    wsOffline: "Connexion perdue — reconnexion en cours…",
    wsPendingMessages: (n: number) => `${n} message${n > 1 ? "s" : ""} en attente d'envoi`,
    wsQueueFull: "File d'attente pleine — le dernier message n'a pas été transmis",
    // ── Ajustement 2 : feedback de resynchronisation d'historique massif ──
    historyResynced: (n: number) => `Historique resynchronisé : ${n} message${n > 1 ? "s" : ""}`,
    // ── Filet de secours 6210d1c : contenu affiché issu du cache local ──
    localCache: "Affichage depuis un cache local — en attente de synchronisation…",
    localCacheWriteFailed:
      "Cache d'affichage local désactivé : le navigateur refuse les écritures. Aucune conversation n'est perdue — le fil est rechargé depuis le serveur ; seul l'affichage immédiat est plus lent.",
    localCacheEvicted: (n: number) =>
      `Cache local : ${n} autre${n > 1 ? "s" : ""} fil${n > 1 ? "s" : ""} évincé${n > 1 ? "s" : ""} pour tenir dans la taille maximale (ils seront rechargés depuis le serveur).`,
    // ── LOT 3 : blocs de timeline de l'historique ──
    toolResultLabel: "Résultat d'outil",
    bashExecutionLabel: "Commande",
    bashExit: (code: number) => `exit ${code}`,
    bashCancelled: "annulée",
    compactionLabel: "Compaction",
    compactionFreed: (n: number) => `${n} tokens de contexte libérés`,
    compactionSummaryLabel: "Résumé",
    // ── Libellé du message envoyé au MODÈLE quand l'utilisateur joint des
    //    fichiers SANS écrire de texte (cf. utils/attachment-message.ts).
    //    Forme fonction (singulier/pluriel) : `names` = noms séparés par « , ».
    attachmentsOnly: {
      one: (names: string) => `[fichier joint sans texte : ${names}]`,
      many: (names: string) => `[fichiers joints sans texte : ${names}]`,
    },
  },
  // ── Descriptions d'outils (C1) ──
  tools: {
    read: "Lit un fichier",
    write: "Écrit un fichier",
    edit: "Modifie un fichier",
    bash: "Exécute",
    grep: "Cherche dans le code",
    glob: "Trouve des fichiers",
    find: "Trouve des fichiers",
    ls: "Liste les fichiers",
    webfetch: "Récupère une URL",
    websearch: "Recherche web",
    todowrite: "Met à jour la todo",
    analyze_file: "Analyse un fichier",
    git_status: "État git",
    git_log: "Log git",
    git_diff: "Diff git",
    git_commit: "Commit",
    git_push: "Push",
    git_pull: "Pull",
    firecrawl_scrape: "Scrape",
    firecrawl_map: "Mappe un site",
    firecrawl_search: "Recherche",
    firecrawl_crawl: "Crawl",
    memory_store: "Mémorise",
    memory_search: "Cherche en mémoire",
    memory_list: "Liste mémoire",
    memory_delete: "Oublie",
    delegate: "Délègue",
    lancer_autotest: "Lance un autotest",
    arreter_autotest: "Arrête l'autotest",
    fallback: "Outil",
  },
  // ── Erreurs d'upload (C1) ──
  upload: {
    failed: "Échec de l'envoi",
    failedWith: (m: string) => `Échec de l'envoi : ${m}`,
    tooLarge: (s: string) => `Fichier trop volumineux : ${s}`,
    imageTooLarge: (s: string) => `Image trop volumineuse (>20 Mo) pour l'analyse vision : ${s}`,
    maxFiles: "10 fichiers maximum par message",
    waiting: (n: number) => `En attente de ${n} fichier(s)...`,
    noData: "Aucune donnée de pièce jointe renvoyée",
  },
  // ── Erreurs d'application (C1) ──
  error: {
    renderError: "ERREUR DE RENDU",
    retry: "RÉESSAYER",
    deleteProject: (m: string) => `Échec de la suppression du projet : ${m}`,
    deleteProjectDefault: "échec de la suppression",
    unexpectedServerResponse: "Réponse inattendue du serveur",
    // ── Erreurs du serveur, traduites PAR CODE (i18n/error-codes.ts) ──
    // Doctrine : le serveur parle ANGLAIS et joint un `code` ; l'interface
    // traduit par code si elle le connaît, sinon elle affiche le texte brut.
    // Les bornes chiffrées reprennent les constantes du backend
    // (MAX_SLOTS=100000, file 5000..43200000 ms, silence 30000..86400000 ms).
    server: {
      provider: {
        typeRequired: "Le type de fournisseur est requis.",
        typeInvalid: "Type de fournisseur inconnu.",
        typeImmutable: "Le type d'un fournisseur ne peut pas être modifié.",
        maxConcurrentInvalid: "maxConcurrentCalls doit être un entier compris entre 1 et 100000.",
        notFound: "Fournisseur introuvable.",
        urlInvalid: "URL invalide : seules les URL http/https munies d'un nom d'hôte valide sont acceptées.",
        testBlockedPrivate: "Adresse bloquée : les adresses privées, locales ou de lien local sont refusées pour ce type de fournisseur.",
        testHttpError: "Le fournisseur a répondu par une erreur HTTP.",
        keyMissing: "Une clé API est requise pour Google Gemini.",
        testFailed: "Échec de la connexion au fournisseur (réseau, DNS ou délai dépassé).",
      },
      modelLibrary: {
        modeRequired: "Le mode est requis pour régler enabled/config/routing.",
        modelUnknown: "Modèle inconnu dans la bibliothèque.",
        modelFieldsRequired: "providerId et modelId sont requis.",
        sourceProjectRequired: "sourceProjectId est requis.",
        routingRequired: "La configuration de routage est requise.",
        noTargetProject: "Aucun projet cible pour cette portée.",
        routingApplyFailed: "Échec de l'application du routage.",
      },
      sharedMemory: {
        authRequired: "Authentification requise : requête locale, en-tête « Authorization: Bearer <jeton agent> » ou « X-API-Key: <clé librarian> » valide.",
        readFailed: "Erreur interne lors de la lecture des mémoires.",
        notFound: "Mémoire introuvable.",
        contentRequired: "« content » est requis et doit être une chaîne non vide.",
        contentTooLarge: "« content » dépasse la taille maximale de 20 Ko.",
        bodyTooLarge: "Le corps de la requête dépasse la taille maximale de 20 Ko.",
        typeInvalid: "Type invalide (valeurs acceptées : preference | decision | pattern ; « summary » est réservé aux checkpoints internes).",
        titleRequired: "« title » est requis (ou doit pouvoir être dérivé d'une ligne non vide de « content »).",
        titleNotSlugifiable: "Titre sans caractère alphanumérique.",
        tagReserved: "Les tags commençant par « external: » sont réservés au serveur et ne peuvent pas être fournis par le client.",
        saveFailed: "Échec de l'enregistrement de la mémoire.",
        writeFailed: "Erreur interne lors de l'écriture de la mémoire.",
        summaryProtected: "Suppression refusée : c'est un checkpoint de compaction (type 'summary'), géré automatiquement par l'extension compaction-checkpoint.",
        deleteFailed: "Échec de la suppression de la mémoire.",
        namespaceUnsupported: "Namespace non implémenté. Seul « public » (alias du store global) est disponible en v1.",
        routeUnknown: "Route inconnue. Voir docs/shared-memory-api.md.",
      },
      agent: {
        notConfigured: "API agent non configurée. Créez une clé API dans Paramètres → Clés API.",
        headerMissing: "En-tête Authorization manquant ou invalide. Format attendu : Bearer <jeton>",
        tokenInvalid: "Jeton agent invalide.",
      },
      settings: {
        alreadyUpToDate: "Déjà à jour.",
        invalidTargetVersion: "Version cible invalide.",
        updateAckRequired: "Cette mise à jour comporte des ruptures : confirmez-les avant de continuer.",
        dockerhubUsernameRequired: "Le nom d'utilisateur Docker Hub est requis.",
        dockerhubTokenRequired: "Le jeton Docker Hub est requis.",
        dockerhubLoginFailed: "Échec de la connexion à Docker Hub.",
        originsInvalid: "Liste d'origines invalide.",
        originsTooMany: "Trop d'origines (64 maximum).",
        isolationInvalid: "Réglage d'isolation invalide.",
        isolationUnavailable:
          "Impossible d'activer l'isolation : le bac à sable (bubblewrap) n'est pas disponible sur ce serveur.",
        buildfarmInvalid: "Réglage du buildfarm invalide.",
        buildfarmProjectUnknown: "Projet inconnu.",
        buildfarmTooManySteps: "Trop de commandes pour un seul autotest (8 maximum).",
        buildfarmCommandInvalid: "Commande invalide (texte sur une ligne, 500 caractères maximum).",
        buildfarmDossierInvalid: "Sous-dossier invalide (chemin relatif au projet, sans « .. »).",
        buildfarmExclusionsInvalid: "Liste d'exclusions invalide (32 entrées maximum).",
        buildfarmTimeoutInvalid: "Délai max invalide (nombre entier de secondes, entre 60 et 7200).",
        buildfarmStepTimeoutInvalid: "Délai par étape invalide (nombre entier de secondes, entre 30 et 3600).",
        providerModelRequired: "provider et modelId sont requis.",
        projectIdRequired: "projectId est requis.",
        thinkingLevelRequired: "level est requis.",
        concurrencyMaxSlotsInvalid: "maxLLMSlots doit être un entier compris entre 1 et 100000.",
        concurrencyProviderMapInvalid: "providerMaxLLMSlots doit être un objet.",
        concurrencyProviderKeyInvalid: "providerMaxLLMSlots : clé de fournisseur invalide.",
        concurrencyProviderSlotsInvalid: "La limite par fournisseur doit être un entier compris entre 1 et 100000.",
        concurrencyQueueTimeoutInvalid: "queueTimeoutMs doit être un entier compris entre 5000 et 43200000.",
        concurrencyStreamSilenceInvalid: "streamSilenceTimeoutMs doit valoir 0 (illimité) ou un entier compris entre 30000 et 86400000.",
        concurrencyAgentTimeoutInvalid: "agentHardTimeoutMs doit être un entier compris entre 0 et 86400000.",
        outputMarginInvalid: "La marge de sortie doit être un nombre entier de tokens (ou vide pour l'automatique).",
        outputMarginOutOfRange: "La marge de sortie doit être comprise entre 0 et 65536 tokens.",
      },
      images: {
        urlRequired: "L'URL du serveur ComfyUI n'est pas configurée.",
        urlInvalid: "URL de serveur ComfyUI invalide (http/https uniquement).",
        urlBlocked: "Adresse lien-local bloquée : utilisez une adresse locale ou privée.",
        urlUnresolvable: "Le nom d'hôte du serveur ComfyUI ne peut pas être résolu.",
        timeoutInvalid: "Le délai max doit être un entier compris entre 10 et 3600 secondes.",
        outputDirInvalid:
          "Le sous-dossier des images doit être un chemin relatif au projet, sans « .. ».",
        testTimeout: "Le serveur ComfyUI n'a pas répondu à temps.",
        testUnreachable: "Serveur ComfyUI injoignable : vérifiez l'URL et que le serveur est démarré.",
        testHttpError: "Le serveur ComfyUI a répondu par une erreur HTTP.",
        testBadResponse: "Le serveur ComfyUI a renvoyé une réponse illisible (JSON attendu).",
        projectInvalid: "Identifiant de projet invalide.",
        projectNotFound: "Projet introuvable.",
        workflowNotFound: "Workflow introuvable dans ce projet.",
        injectPathInvalid: "Chemin d'image invalide (il doit être relatif au projet).",
        injectFileNotFound: "Fichier image introuvable dans le projet.",
        injectNotImage: "Seules les images peuvent être affichées dans le fil.",
        workflowInvalid: "Le graphe n'est pas un JSON ComfyUI valide au format API.",
        workflowFormatUnsupported:
          "Ce fichier est un workflow d'interface (nodes/links) : dans ComfyUI, utilisez « Save (API Format) ».",
        workflowLabelDuplicate:
          "Un même titre d'étiquette est porté par plusieurs nœuds : chaque étiquette doit désigner un seul nœud.",
        workflowLabelUnsupported:
          "Une étiquette est posée sur un nœud qui ne porte pas la valeur attendue (champ inscriptible introuvable).",
        workflowLabelsMissing:
          "Étiquettes obligatoires manquantes dans le graphe (PIWEB_PROMPT et PIWEB_OUTPUT).",
        workflowNameInvalid: "Le nom du workflow est invalide (1 à 60 caractères).",
        workflowNameDuplicate: "Un workflow porte déjà ce nom dans ce projet.",
        workflowDescriptionInvalid: "La description du workflow est obligatoire.",
        workflowDescriptionTooLong: "La description du workflow dépasse 200 caractères.",
        workflowInstructionsInvalid: "Les consignes doivent être un texte.",
        workflowInstructionsTooLong:
          "Les consignes dépassent 8 000 caractères (rien n'est tronqué : raccourcissez-les).",
        workflowRatioInvalid: "Ratio invalide (format attendu « largeur:hauteur », par exemple 16:9).",
        workflowTooLarge: "Le graphe du workflow dépasse 2 Mo.",
        workflowLimitReached: "Le nombre maximal de workflows (20) est atteint pour ce projet.",
        workflowsStorageCorrupt:
          "Le fichier des workflows de ce projet est illisible : il n'est pas écrasé automatiquement.",
        workflowsStorageFailed: "Échec de l'enregistrement des workflows du projet.",
        // ── Client ComfyUI + générateur (lot 4 : images/comfy-client.ts, images/generator.ts) ──
        comfyNotConfigured: "Aucun serveur ComfyUI n'est configuré (Réglages → Images).",
        comfyUrlInvalid: "URL de serveur ComfyUI invalide.",
        comfyUrlBlocked: "Adresse de serveur ComfyUI bloquée (lien-local interdit).",
        comfyUnreachable: "Serveur ComfyUI injoignable : vérifiez l'URL, le port et que le serveur est démarré.",
        comfyHttpError: "Le serveur ComfyUI a répondu par une erreur HTTP.",
        comfyPromptRejected: "Le serveur ComfyUI a refusé le workflow (graphe invalide ou nœud en erreur).",
        comfyTimeout: "Le serveur ComfyUI n'a pas répondu dans le délai imparti.",
        comfyBadResponse: "Le serveur ComfyUI a renvoyé une réponse inexploitable.",
        comfyNotImage: "Le serveur ComfyUI a renvoyé autre chose qu'une image.",
        comfyImageTooLarge: "L'image générée dépasse la taille maximale autorisée : elle n'est pas conservée.",
        comfyNoImage: "Le nœud de sortie du workflow n'a produit aucune image.",
        comfyExecutionFailed: "L'exécution du workflow a échoué sur le serveur ComfyUI.",
        comfyJobLost: "Le travail a disparu de la file du serveur sans produire de résultat.",
        comfyGenerationTimeout: "La génération n'a pas abouti dans le délai maximal configuré.",
        comfyCancelled: "La génération d'image a été annulée.",
        promptRequired: "Le prompt est obligatoire : décrivez l'image à produire.",
        promptTooLong: "Le prompt dépasse la longueur maximale autorisée (rien n'est tronqué : raccourcissez-le).",
        negativeTooLong: "Le prompt négatif dépasse la longueur maximale autorisée.",
        modelInvalid: "Le nom du modèle est invalide.",
        sizeInvalid: "Les dimensions doivent être des entiers compris entre 64 et 4096 pixels.",
        ratioInvalid: "Ratio invalide (format attendu « largeur:hauteur », par exemple 16:9).",
        seedInvalid: "La graine doit être un entier positif.",
        workflowLabelMissing: "Le workflow n'a pas l'étiquette obligatoire PIWEB_OUTPUT : le nœud de sortie est inconnu.",
        workflowNodeMissing: "Un nœud étiqueté du workflow est absent du graphe.",
        projectRootInvalid: "Le dossier du projet est introuvable : l'image ne peut pas être enregistrée.",
        imagePathEscape: "Le chemin de sortie sortirait du projet : écriture refusée.",
        imageWriteFailed: "Impossible d'enregistrer le fichier image dans le projet.",
      },
      gitCredentials: {
        invalid:
          "Jeton d'accès invalide : il doit être renseigné et ne pas dépasser 4096 caractères.",
        invalidHost:
          "Hôte invalide : indiquez un nom d'hôte nu (par exemple gitlab.exemple.fr), sans schéma, sans chemin et sans port.",
        exists:
          "Un jeton est déjà enregistré pour cet hôte. Confirmez le remplacement : le nouveau jeton s'appliquera à TOUS les dépôts de cet hôte.",
        storeUnreadable:
          "Le fichier des identifiants n'a pas pu être écrit : le jeton n'a PAS été enregistré. Déplacez (ou restaurez) le fichier « .data/credentials.enc » du dossier de données de Pi-Web, redémarrez Pi-Web, puis enregistrez le jeton à nouveau.",
        remoteHostUnknown:
          "Impossible de déterminer l'hôte du dépôt : vérifiez l'URL distante (par exemple https://gitlab.exemple.fr/groupe/projet.git). Rien n'a été enregistré.",
      },
      // ── Graphe de code CBM (routes/cbm.ts, pi/cbm-reindex.ts) ──
      cbm: {
        projectIdRequired: "L'identifiant du projet (projectId) est requis.",
        projectNotFound: "Projet introuvable.",
        projectCwdMissing: "Le projet n'a aucun dossier à indexer.",
        linkedNoSubprojects:
          "Ce projet lié n'a aucun sous-projet résolu à indexer (vérifiez les liens du projet lié).",
        reindexInProgress: "Une indexation CBM est déjà en cours : réessayez dans un instant.",
        binaryNotFound:
          "Le binaire codebase-memory-mcp est introuvable : le graphe CBM est indisponible.",
        reindexFailed: "L'indexation CBM a échoué.",
      },
    },
  },

  // ── Panneaux (titres de fenêtres flottantes + sélecteur d'en-tête) ──
  panels: {
    pi: "PI",
    terminal: "TERMINAL",
    files: "FICHIERS",
    skills: "SKILLS",
    short: {
      pi: "PI",
      terminal: "TERM",
      files: "FICHIERS",
      skills: "SKILLS",
    },
    // Libellés LONGS des panneaux (sélecteur de slot de LayoutRenderer et
    // onglet Disposition) — ex-PANEL_LABELS de types.ts.
    labels: {
      pi: "PI (Chat)",
      terminal: "Terminal",
      files: "Fichiers",
      skills: "Compétences",
    },
  },
  newChatConfirm: {
    title: "NOUVELLE CONVERSATION",
    description: "Cette action va démarrer une nouvelle conversation et effacer la conversation actuelle.",
    warning: "Les messages actuels seront définitivement perdus. Cette action est irréversible.",
  },
  settings: {
    // Titre de la modale de réglages (en-tête).
    title: "RÉGLAGES",
    tabs: {
      models: "Bibliothèque de modèles",
      analysis: "Modèles d'analyse",
      extensions: "Extensions & Compétences",
      general: "Général",
      images: "Images",
      memory: "Mémoire",
      security: "Sécurité",
      buildfarm: "Buildfarm",
      layout: "Disposition",
      shortcuts: "Raccourcis",
      apiKeys: "Clés API",
    },
    // Bouton « Clear » des sélecteurs de modèles (onglet Modèles d'analyse).
    clear: "Effacer",
    // ── MCP (lecture seule, onglet Extensions) ──
    mcp: {
      readOnly: "lecture seule",
      none: "Aucun serveur MCP configuré",
      disabled: "désactivé",
      directPrefix: "Les outils n'atteignent le modèle qu'avec",
    },
    // ── Onglet « Modèles d'analyse » ──
    analysis: {
      visionModelAria: "Modèle de vision",
      title: "Modèles d'analyse",
      intro:
        "Configurez les modèles utilisés pour l'analyse de fichiers (PDF, images, audio, etc.). Si aucun modèle n'est défini, le modèle de la conversation principale sera utilisé (ou l'extraction brute pour les fichiers texte).",
      visionModelTitle: "Modèle de vision",
      visionModelDesc:
        "Utilisé pour l'analyse d'images quand le modèle principal ne gère pas la vision",
      noneUseMainModel: "— Aucun (utiliser le modèle principal) —",
      noVisionModels:
        "Aucun modèle capable de vision. Ajoutez un modèle compatible vision dans la Bibliothèque de modèles.",
      visionModelsAvailable: (n: number) => `${n} modèle(s) de vision disponible(s)`,
      audioModelTitle: "Modèle audio / transcription",
      audioModelDesc: "Utilisé pour la transcription audio (nécessite un service compatible)",
      notConfigured: "— Non configuré —",
      audioWhisperNote:
        "La transcription audio nécessite un service compatible Whisper. Bientôt disponible.",
      commitModelTitle: "Modèle de message de commit",
      commitModelDesc: "Utilisé pour générer les messages de commit par IA",
      useDefaultModel: "— Utiliser le modèle par défaut —",
      librarianModelTitle: "Modèle du libraire",
      librarianModelDesc:
        "Utilisé pour la synthèse de documentation dans le service libraire",
      webclawTitle: "Configuration Webclaw",
      webclawDesc: "Service de scraping et de recherche web pour le libraire",
      webclawUrlLabel: "URL",
      tavilyTitle: "Clé API Tavily",
      tavilyDesc:
        "API de recherche web pour le libraire (utilisée quand la recherche Webclaw est indisponible)",
      // Bouton d'enregistrement des blocs Webclaw / Tavily.
      save: "ENREGISTRER",
      apiKeyLabel: "Clé API",
      // Ligne « Get a free key at tavily.com (1000 searches/month free) » :
      // le domaine est un lien, d'où deux fragments autour de <a>.
      tavilyFreeKeyPrefix: "Obtenez une clé gratuite sur",
      tavilyFreeKeySuffix: "(1000 recherches/mois offertes)",
      howItWorks: {
        title: "Fonctionnement de l'analyse de fichiers",
        pdfLabel: "PDF et texte",
        pdfDesc: "— Extrait directement, aucun modèle requis",
        imagesLabel: "Images",
        imagesDesc:
          "— Envoyées au modèle principal s'il gère la vision, sinon au modèle de vision ci-dessus",
        audioLabel: "Audio",
        audioDesc: "— Nécessite un service de transcription (pas encore disponible)",
        videoLabel: "Vidéo",
        videoDesc: "— Nécessite ffmpeg + transcription (pas encore disponible)",
      },
    },
    // ── Onglet « Extensions & Compétences » ──
    extensions: {
      reloadHint:
        "Les extensions et les compétences sont chargées au démarrage d'une session Pi. Les modifications nécessitent un rechargement de la session.",
      reloadSession: "Recharger la session",
      reloading: "Rechargement…",
      reloaded: "✓ Rechargé",
      reloadError: "Échec du rechargement de la session",
      subTabs: {
        packages: "PAQUETS",
        resources: "RESSOURCES",
      },
      packagePlaceholder: "paquet npm ou URL git (ex. @pi/extension-memory)",
      installing: "Installation...",
      add: "AJOUTER",
      noPackages: "Aucun paquet installé pour le moment.",
      remove: "Supprimer",
      unknownType: "inconnu",
      scopeProject: "projet",
      addError: "Échec de l'ajout du paquet",
      configPrefix: "Config :",
      manualAddLabel: "Ajouter un chemin de ressource manuellement :",
      manualType: {
        extension: "Extension",
        skill: "Compétence",
        prompt: "Prompt",
        theme: "Thème",
      },
    },
    // ── Listes de ressources (interrupteurs Activer/Désactiver) ──
    resources: {
      enable: "Activer",
      disable: "Désactiver",
      // En-têtes de section par type de ressource (ResourceSection).
      labels: {
        extensions: "Extensions",
        skills: "Compétences",
        prompts: "Prompts",
        themes: "Thèmes",
      },
      // Message « aucune ressource de ce type » : la formulation dépend du
      // genre du nom en français d'où la table interne (EN = « No <type> … »).
      none: (type: string) => {
        const messages: Record<string, string> = {
          extensions: "Aucune extension configurée",
          skills: "Aucune compétence configurée",
          prompts: "Aucun prompt configuré",
          themes: "Aucun thème configuré",
        };
        return messages[type] || "Aucune ressource configurée";
      },
    },
    // ── Onglet « Clés API » ──
    apiKeys: {
      namePlaceholder: "Nom de la clé (ex. Mon agent)",
      deleteKey: "Supprimer la clé",
      // Phrase d'introduction : le fragment de code
      // `Authorization: Bearer <token>` n'est pas traduit (d'où deux morceaux).
      introPrefix:
        "Les clés API permettent à des agents externes (OpenClaw, Hermes, scripts maison) d'interagir avec Pi-Web. Utilisez le jeton dans l'en-tête",
      introSuffix: "header.",
      create: "+ Créer",
      none: "Aucune clé API pour le moment. Créez-en une pour activer l'API agent.",
      reveal: "👁 Révéler",
      created: (date: string) => `Créée : ${date}`,
      lastUsed: (date: string) => `Dernière utilisation : ${date}`,
    },
    // ── Clés API du libraire (section de l'onglet « Clés API ») ──
    librarianKeys: {
      namePlaceholder: "Nom de l'agent (ex. openclaw)",
      revokeKey: "Révoquer la clé",
      title: "Clés API du libraire",
      description:
        "Clés API permettant aux agents externes d'accéder au service libraire (recherche, archivage, bibliothèque). Les agents doivent envoyer X-API-Key EN PLUS de leur jeton Bearer sur les routes du libraire.",
      newKeyCreated: "✓ Nouvelle clé créée — copiez-la maintenant (affichée une seule fois) :",
      generate: "+ Générer",
      noKeys: "Aucune clé API du libraire pour le moment.",
      created: (date: string) => `Créée : ${date}`,
    },
    // ── Onglet « Raccourcis » ──
    shortcuts: {
      browserConflict: "Conflit avec raccourci navigateur",
      intro:
        "Liste des raccourcis clavier disponibles dans Pi-Web. Certains raccourcis peuvent entrer en conflit avec le navigateur (voir ⚠).",
      categories: {
        application: "Application",
        chat: "Chat",
        modals: "Modales",
      },
      desc: {
        openSettings: "Ouvrir Settings",
        toggleDebug: "Afficher/masquer la superposition de débogage",
        closeModalViewer: "Fermer modale / viewer / abort",
        toggleDisplayDetail:
          "Déplier/Replier le détail d'affichage (blocs réflexion, sorties d'outils, sous-agents)",
        cycleThinking: "Cycle niveau de réflexion (off→high)",
        sendMessage: "Envoyer le message",
        newLine: "Nouvelle ligne dans le message",
        confirmSave: "Confirmer / sauvegarder",
        closeModal: "Fermer la modale",
      },
      footer:
        "💡 Les raccourcis sont codés en dur. Une future version permettra de les personnaliser (cf. ROADMAP.md → \"Onglet Raccourcis clavier dans Settings\").",
    },
    // ── Onglet « Disposition » ──
    layout: {
      defaultSlotOrder: "ORDRE DES EMPLACEMENTS PAR DÉFAUT",
      intro:
        "Configure la disposition pour 2 et 3 panneaux actifs (4+ revient à des volets égaux). Activez/désactivez les panneaux via les boutons de l'en-tête. Utilisez la liste déroulante dans l'en-tête de chaque panneau pour échanger les modules.",
      panels2: "2 PANNEAUX",
      panels3: "3 PANNEAUX",
      slotOrderHint:
        "L'ordre détermine quel panneau va dans quelle position. Échange possible à l'exécution via les listes déroulantes.",
      resizeHint:
        "Faites glisser les séparateurs entre panneaux pour redimensionner. Les tailles sont enregistrées par type de disposition.",
      // Libellés des dispositions (clé = type de disposition).
      layouts: {
        horizontal2: "◫ Côte à côte",
        vertical2: "⬜ Empilés",
        horizontal3: "◫◫◫ 3 colonnes",
        vertical3: "3 lignes",
        top2Bottom1: "2 en haut / 1 en bas",
        top1Bottom2: "1 en haut / 2 en bas",
        left2Right1: "2 à gauche / 1 à droite",
        left1Right2: "1 à gauche / 2 à droite",
      },
    },
    general: {
      title: "Général",
      saveError: "Échec de l'enregistrement des réglages",
      // ── Authentification HTTP Basic de l'interface web ──
      auth: {
        title: "AUTHENTIFICATION DE L'INTERFACE WEB",
        description:
          "Définissez des identifiants pour protéger l'interface web par HTTP Basic Authentication. Laisser vide pour désactiver l'authentification.",
        username: "Nom d'utilisateur",
        password: "Mot de passe",
        usernamePlaceholder: "admin",
        // Masque de mot de passe (identique dans les deux langues).
        passwordPlaceholder: "••••••••",
        save: "ENREGISTRER LES IDENTIFIANTS",
      },
      language: "Langue",
      systemDefault: "Langue du système",
      // ── Réglage renommé (LOT 1) : ex-thinkExpand → displayDetail — pilote le
      // repli de TOUS les blocs de détail (réflexion, sorties d'outils,
      // sous-agents). Les échecs restent dépliés quelle que soit la valeur.
      displayDetail: "Déplier le détail d'affichage par défaut",
      displayDetailDesc: "Déplier automatiquement les blocs de détail (réflexion, sorties d'outils, sous-agents). Les échecs restent toujours dépliés.",
      concurrency: {
        title: "CONCURRENCE",
        description: "Limite le nombre d'appels LLM et de sessions agent simultanés. Les appels en attente sont mis en file d'attente.",
        llmSlots: "☎️ LLM slots max (défaut global)",
        queueTimeout: "⏳ Délai d'attente en file (secondes)",
        queueTimeoutHint: "Temps max qu'un appel attend dans la file avant d'être abandonné (5 s à 12 h / 43200 s). Défaut : 3600 s (1 h).",
        durationsTitle: "⏱ DURÉES & LIMITES",
        silenceTimeout: "Délai de silence de flux (minutes)",
        silenceTimeoutHint: "Un run n'est arrêté qu'après ce délai SANS aucun événement streamé. Chaque événement réinitialise le compteur → une génération de plusieurs heures n'est jamais coupée. 0 = illimité. Défaut : 15 min.",
        hardTimeout: "Garde-fou de dernier recours (minutes)",
        hardTimeoutHint: "Plafond de durée totale, optionnel. Laisser à 0 (désactivé) pour ne jamais couper un long travail par sa durée. Défaut : 0.",
        save: "ENREGISTRER",
        perProviderMoved: "Le nombre d'appels simultanés par fournisseur se règle dans la fiche de chaque fournisseur (Bibliothèque de modèles → Fournisseurs). Défaut : 3.",
        usageByProvider: "Utilisation par provider",
        usageEmpty: "Aucune activité LLM.",
        usageRow: (provider: string, used: number, max: number, queue: number) =>
          `${provider} · ${used}/${max} utilisé${queue > 0 ? ` · ${queue} en attente` : ""}`,
        statsLlm: (used: number, max: number, queue: number) =>
          `☎️ LLM (défaut global) : ${used}/${max} utilisé${queue > 0 ? ` · ${queue} en attente` : ""}`,
        saveError: "Échec de l'enregistrement de la concurrence",
      },
      // ── Plafond de SORTIE : « sortie ≤ fenêtre − entrée », recalculé à chaque
      // requête (voir backend/src/pi/output-cap.ts).
      outputCap: {
        title: "PLAFOND DE SORTIE",
        description: "Borne le budget de tokens en sortie d'un modèle à ce qu'il reste de sa fenêtre de contexte (fenêtre − entrée − marge), recalculé à chaque requête.",
        margin: "Marge de sécurité (tokens)",
        marginAuto: "Automatique",
        marginHint: "Marge retirée de la fenêtre avant de borner la sortie. Vide = automatique : 1 % de la fenêtre, borné entre 1 024 et 4 096 (128 k → 1 311 · 256 k → 2 622 · 1 M → 4 096).",
        save: "ENREGISTRER",
        saveError: "Échec de l'enregistrement de la marge de sortie",
      },
      // ── Libry (Lot B) : Pi-Web est CLIENT du service libraire Libry.
      // URL + clé API (la clé n'est jamais réaffichée) et interrupteur
      // `librarian.backend` : "local" = libraire interne de Pi-Web (défaut),
      // "libry" = service Libry. Bascule relue à chaud, réversible.
      libry: {
        title: "LIBRY — SERVICE LIBRAIRE",
        description: "Libry est le service libraire (documents, recherche web, capture d'écran). Pi-Web en est le client : ses recherches et archivages du libraire passent par ce service.",
        backendLabel: "Backend du libraire",
        backendLocal: "Pi-Web (local)",
        backendLibry: "Service Libry",
        activeBackend: (backend: string) => `Backend actif : ${backend}`,
        backendHint: "Sur « Service Libry », les outils librarian_search et librarian_archive ainsi que l'entretien automatique passent par le service Libry. Réversible à tout moment : revenir sur « Pi-Web (local) » suffit.",
        urlLabel: "URL du service",
        // Exemple d'URL (identique dans les deux langues).
        urlPlaceholder: "http://libry:3007",
        apiKeyLabel: "Clé API",
        apiKeyHint: "Laisser vide pour conserver la clé actuelle.",
        envManaged: "Géré par l'environnement",
        save: "ENREGISTRER",
        saveError: "Échec de l'enregistrement des réglages Libry",
      },
      additional: "Des paramètres supplémentaires seront ajoutés ici si nécessaire.",
    },
    // ── Onglet Images : génération d'images via un serveur ComfyUI ──
    images: {
      title: "GÉNÉRATION D'IMAGES (COMFYUI)",
      description:
        "Serveur ComfyUI utilisé pour générer des images. Les images produites sont enregistrées dans le projet (dossier de sortie ci-dessous).",
      urlLabel: "URL du serveur ComfyUI",
      // Exemple d'URL (identique dans les deux langues).
      urlPlaceholder: "http://127.0.0.1:8188",
      apiKeyLabel: "Clé API (optionnelle)",
      apiKeyHint: "Laisser vide pour conserver la clé actuelle.",
      timeoutLabel: "Délai max (secondes)",
      timeoutHint: "Délai maximal d'une génération, en secondes (10 à 3600).",
      outputDirLabel: "Sous-dossier des images",
      outputDirHint: "Dossier du projet où sont écrites les images (par défaut assets/images).",
      envManaged: "Géré par l'environnement",
      save: "ENREGISTRER",
      saveError: "Échec de l'enregistrement des réglages d'images",
      test: "TESTER LA CONNEXION",
      testing: "TEST EN COURS…",
      testSuccess: (version: string, seconds: string) =>
        version
          ? `✓ Connecté à ComfyUI ${version} (${seconds} s)`
          : `✓ Connecté à ComfyUI (${seconds} s)`,
      testFailure: (message: string) => `✗ Échec du test : ${message}`,
      testDefaultError: "Connexion au serveur ComfyUI impossible",
      // ── Workflows ComfyUI par projet ──
      workflows: {
        title: "WORKFLOWS DU PROJET",
        description:
          "Workflows ComfyUI propres à chaque projet (un logo, un personnage de jeu…). Ils vivent côté serveur, hors du dépôt.",
        noProject: "Aucun projet actif : sélectionnez un projet pour gérer ses workflows.",
        empty: "Aucun workflow enregistré pour ce projet.",
        count: (count: string, max: string) => `${count} / ${max} workflows`,
        add: "AJOUTER UN WORKFLOW",
        addTitle: "NOUVEAU WORKFLOW",
        editTitle: (name: string) => `MODIFIER « ${name} »`,
        edit: "Modifier",
        remove: "Supprimer",
        setDefault: "Définir par défaut",
        defaultBadge: "par défaut",
        nodes: (count: string) => `${count} nœud(s)`,
        nameLabel: "Nom du workflow",
        namePlaceholder: "logo, perso, photo…",
        descriptionLabel: "Description courte (sert au choix)",
        descriptionPlaceholder: "Logo — marque vectorielle, aplats, fond uni",
        instructionsLabel: "Consignes pour le modèle (lues à la demande)",
        instructionsPlaceholder: "Comment écrire la scène pour que ce workflow rende ce que vous voulez…",
        ratioLabel: "Ratio (optionnel)",
        // Exemple de ratio (identique dans les deux langues).
        ratioPlaceholder: "16:9",
        defaultLabel: "Workflow par défaut du projet",
        graphLabel: "Graphe ComfyUI (JSON au format API)",
        graphPlaceholder: "Collez ici le JSON « Save (API Format) » de ComfyUI…",
        graphEditHint: "Laisser vide pour conserver le graphe actuel.",
        labelsTitle: "Étiquettes",
        labelsRequiredHint: "Obligatoires : PIWEB_PROMPT et PIWEB_OUTPUT.",
        labelRequired: (label: string) => `${label} (obligatoire)`,
        create: "AJOUTER",
        save: "ENREGISTRER",
        saving: "ENREGISTREMENT…",
        cancel: "ANNULER",
        saved: "Workflow enregistré",
        deleted: "Workflow supprimé",
        deleteConfirm: (name: string) => `Supprimer le workflow « ${name} » ?`,
        loadError: "Impossible de charger les workflows du projet",
        saveError: "Échec de l'enregistrement du workflow",
        deleteError: "Échec de la suppression du workflow",
        missingLabels: (labels: string) => `Étiquettes manquantes : ${labels}`,
      },
      // ── Essayer un workflow (panneau de la brique HolafImagegen) ──
      try: {
        title: "ESSAYER UN WORKFLOW",
        description:
          "Prépare une demande d'image : choisissez un workflow du projet, décrivez la scène, choisissez un format.",
        hint:
          "La génération se lance dans le chat : l'agent appelle l'outil de génération d'image et l'image est enregistrée dans le projet. La demande préparée est copiée : collez-la dans le chat.",
        noProject: "Aucun projet actif : sélectionnez un projet pour préparer une demande.",
        noWorkflows: "Aucun workflow dans ce projet : ajoutez-en un ci-dessus (le style reste facultatif).",
        loadError: "Impossible de charger les workflows du projet",
        scene: "Scène de l'image",
        scenePlaceholder: "Un renard roux dans la neige, lumière douce du matin…",
        workflow: "Style (workflow)",
        format: "Format",
        formatSquare: "Carré (1024 × 1024)",
        formatLandscape: "Paysage (1536 × 1024)",
        formatPortrait: "Portrait (1024 × 1536)",
        prepare: "PRÉPARER LA DEMANDE",
        cancel: "ANNULER",
        running: "Préparation…",
        ready: "Prête",
        open: "Ouvrir",
        error: "Préparation impossible",
        imageAlt: "Image générée",
        copied: "Demande copiée : collez-la dans le chat.",
        copyFailed: "Demande prête ci-dessous : copiez-la dans le chat.",
        requestLabel: "Demande à coller dans le chat",
        request: (scene: string, workflow: string, format: string) =>
          workflow
            ? `Génère une image : ${scene} (style « ${workflow} », format ${format}).`
            : `Génère une image : ${scene} (format ${format}).`,
      },
    },
    security: {
      origins: {
        title: "ORIGINES AUTORISÉES",
        description: "Origines autorisées à accéder à l'API et au WebSocket (en complément des jetons d'agent et des connexions locales). Laisser vide pour n'utiliser que les variables d'environnement. Les changements prennent effet immédiatement, sans redémarrage.",
        add: "Ajouter une origine",
        remove: "Supprimer",
        // Exemple d'URL (identique dans les deux langues).
        placeholder: "https://pi.example.com",
        save: "ENREGISTRER",
        saving: "ENREGISTREMENT…",
        saved: "✓ ENREGISTRÉ",
        loading: "Chargement…",
        loadError: "Échec du chargement des origines autorisées",
        saveError: "Échec de l'enregistrement",
        invalidOrigin: (o: string) => `Origine invalide : ${o}`,
        effectiveValue: "Valeur effective",
        source: "Source",
        sourceEnv: "Variables d'environnement (ALLOWED_ORIGINS / WS_ALLOWED_ORIGINS)",
        sourceUi: "Configuration UI (cette page)",
        sourceEnvUi: "Environnement + configuration UI (union)",
        sourceDefault: "Aucune configuration — toutes les origines sont autorisées (*)",
        wildcardHint: "\"*\" autorise toutes les origines (déconseillé sans reverse proxy).",
      },
      isolation: {
        title: "ISOLATION DISQUE DU LLM",
        description: "Empêche l'agent d'un projet d'aller lire ou modifier les fichiers des AUTRES projets installés sur la même machine.",
        label: "Isoler les accès disque (un projet ne voit que son dossier)",
        help: "Ce que ça fait : le terminal de l'agent et ses outils de lecture/écriture de fichiers ne voient que le dossier du projet (et ses sous-projets liés). Ce que ça ne fait pas : le terminal manuel de Pi-Web reste hors isolation, et l'accès au réseau reste ouvert.",
        loading: "Chargement…",
        loadError: "Échec du chargement de l'état de l'isolation",
        saveError: "Échec de l'enregistrement de l'isolation",
        availableHint: "Isolation disponible : l'activation prend effet immédiatement, sans redémarrage.",
        unavailable: "Indisponible : le bac à sable « bubblewrap » n'est pas installé dans l'image — l'isolation ne peut pas être activée pour le moment.",
        reason: "Détail technique",
      },
    },
    // ── Buildfarm : autotest en fond (réglage global + par projet) ──
    buildfarm: {
      title: "BUILDFARM — AUTOTEST EN FOND",
      description:
        "À la fin d'un tour, Pi-Web lance les tests du projet dans une copie jetable (bac à sable) et livre le verdict dans le fil, sans consommer de jeton. Cet écran règle ce qui est exécuté : pour lancer un autotest, demandez-le à l'orchestrateur.",
      loading: "Chargement…",
      loadError: "Échec du chargement du réglage du buildfarm",
      saveError: "Échec de l'enregistrement du réglage du buildfarm",
      globalToggle: "Activer le buildfarm (réglage global, valable pour tous les projets)",
      globalOffHint: "Buildfarm désactivé globalement : aucun autotest ne sera lancé, même pour un projet activé ci-dessous.",
      noProjects: "Aucun projet enregistré.",
      projectInactiveGlobal: "inactif (buildfarm global désactivé)",
      projectEnabled: "Autotest activé pour ce projet",
      linkedBadge: "workspace lié",
      linkedHint:
        "Projet lié : par défaut l'autotest couvre TOUT le workspace (tous les sous-projets) et peut être long. Restreignez-le avec les commandes ci-dessous (par exemple le backend et le frontend d'un seul sous-projet).",
      detectionTitle: "DÉTECTION AUTOMATIQUE",
      detectionNone: "Rien détecté automatiquement dans ce dossier (aucun test reconnu).",
      detectionError: "Détection impossible",
      detectionHint: "Sans commande configurée ci-dessous, ce sont les commandes détectées qui sont exécutées.",
      commandsTitle: "COMMANDES EXÉCUTÉES (remplacent la détection)",
      commandsNone: "Aucune commande configurée : la détection automatique s'applique.",
      commandNamePlaceholder: "Libellé",
      commandPlaceholder: "commande (ex. npx vitest run)",
      commandFolderPlaceholder: "sous-dossier (racine si vide)",
      addCommand: "Ajouter une commande",
      removeCommand: "Retirer la commande",
      moveUp: "Monter",
      moveDown: "Descendre",
      useDetection: "Reprendre la détection",
      resetProject: "Réinitialiser ce projet",
      maxStepsHint: (n: string) => `Maximum ${n} commandes par autotest.`,
      exclusionsTitle: "EXCLUSIONS DU SNAPSHOT (TAR)",
      exclusionsHint: "Séparées par des espaces ou des virgules. Par défaut :",
      exclusionsCustomWarning:
        "Ce projet a sa propre liste d'exclusions : elle REMPLACE la liste par défaut (pas de fusion) — pensez à y remettre .gradle build local.properties si le projet est Gradle/Android.",
      exclusionsPlaceholder: "node_modules .git dist .data *.tsbuildinfo .gradle build local.properties",
      previewTitle: "APERÇU — ÉTAPES DU PROCHAIN AUTOTEST",
      previewEmpty: "Aucune étape : le buildfarm ne lancera rien pour ce projet.",
      timeoutsTitle: "DÉLAIS",
      timeoutLabel: "Délai max d'un autotest (minutes)",
      timeoutHint: (min: string, max: string, def: string) =>
        `Au-delà, le job est arrêté et le rapport dit quelles étapes étaient prévues et où il s'est arrêté. Entre ${min} et ${max} minutes (défaut ${def} min).`,
      stepTimeoutLabel: "Délai max par étape (minutes)",
      stepTimeoutHint: (min: string, max: string, def: string) =>
        `Une étape trop longue est marquée « délai dépassé » et les étapes suivantes tournent quand même. Entre ${min} et ${max} minutes (défaut ${def} min).`,
      timeoutSecondsEquivalent: (s: string) => `soit ${s} s`,
      timeoutInvalid: "Délai invalide : indiquez un nombre entier de minutes dans les bornes indiquées.",
      timeoutEnvOverride:
        "Le serveur impose le délai max par la variable PIWEB_BUILDFARM_TIMEOUT_MS : la valeur enregistrée ici est conservée, mais c'est la variable qui s'applique.",
      projectTimeoutsTitle: "DÉLAIS DE CE PROJET (remplacent les délais globaux)",
      projectTimeoutLabel: "Délai max d'un autotest (minutes)",
      projectStepTimeoutLabel: "Délai max par étape (minutes)",
      projectTimeoutPlaceholder: "global",
      projectTimeoutHint: (globalMin: string) =>
        `Champ vide ⇒ le délai global s'applique (${globalMin} min). Sinon, la valeur de ce projet remplace le global.`,
      projectTimeoutInvalid:
        "Délai du projet invalide : laissez le champ vide (délai global) ou indiquez un nombre entier de minutes dans les bornes.",
      save: "Enregistrer",
      saving: "Enregistrement…",
      saved: "Enregistré",
      saveHint: "Prise en compte immédiate, sans redémarrage. Un autotest déjà lancé n'est pas modifié.",
    },
    dockerhub: {
      title: "Docker Hub",
      username: "Nom d'utilisateur",
      usernamePlaceholder: "nom d'utilisateur",
      token: "Access Token",
      // Préfixe de token (identique dans les deux langues).
      tokenPlaceholder: "dckr_pat_••••••••",
      tokenHint: "Authentifie les docker pull / compose pull exécutés dans le container — évite l'erreur « toomanyrequests » (rate limit des pulls anonymes). Créez un Access Token sur :",
      connect: "CONNECTER",
      connectedAs: (u: string) => `✓ Connecté en tant que ${u}`,
      notConfigured: "Non configuré — les pulls sont limités au quota anonyme",
      saved: "✓ CONNECTÉ",
      error: "Échec de la connexion Docker Hub",
    },
  },
  statusBar: {
    noProject: "Aucun projet",
    ctx: (n: string) => `ctx ${n}K`,
    contextTooltip: (ctx: string, total: string) => `Contexte : ${ctx} jetons\nTotal : ${total} jetons`,
    contextWindow: "Fenêtre de contexte du modèle",
    // Après compaction, le SDK ne connaît plus la taille du contexte : on
    // l'annonce explicitement au lieu d'afficher l'ancienne valeur.
    ctxCompacted: "ctx — compacté",
    contextCompactedTooltip: (total: string) =>
      `Contexte compacté — la taille exacte en jetons sera connue au prochain message (aucune estimation affichée).\nTotal : ${total} jetons`,
    contextPercentUnknown: "—",
    // Modèle de la session NON résolu (absent, fournisseur sentinelle
    // « unknown », ou retiré de la bibliothèque) : état explicite + action
    // (le libellé est un bouton qui ouvre le sélecteur de modèle).
    modelMissing: "Modèle introuvable — choisir un modèle",
    modelMissingTooltip:
      "Aucun modèle utilisable n'est appliqué à cette session (absent, fournisseur inconnu, ou retiré de la bibliothèque) — cliquez pour choisir un modèle",
  },
  usage: {
    title: "Statistiques d'utilisation",
    today: "Aujourd'hui",
    thisWeek: "Cette semaine",
    thisMonth: "Ce mois",
    all: "Tout",
    totalTokens: "Total de jetons",
    inputTokens: "Jetons d'entrée",
    outputTokens: "Jetons de sortie",
    hour: "Heure",
    day: "Jour",
    model: "Modèle",
    period: "Période",
    hourDisabled: "Disponible uniquement sur Aujourd'hui",
    totalInput: "Total entrée",
    totalOutput: "Total sortie",
    group: "Groupe",
    chartType: "Type",
    chartBar: "Barres",
    chartLine: "Ligne",
    chartPie: "Camembert",
    loadError: "Erreur de chargement",
    noDataForPeriod: "Aucune donnée pour cette période",
    totalLabel: "Total :",
    input: "Entrée",
    output: "Sortie",
  },
  viewer: {
    close: "Fermer",
    attachment: "Pièce jointe",
    image: "Image",
    fit: "Ajuster (fit)",
    zoomIn: "Zoom avant",
    zoomOut: "Zoom arrière",
  },
  // ── Fenêtre d'aperçu (flottante) ──
  preview: {
    refresh: "Actualiser",
    mobile: "Vue mobile (375px)",
    desktop: "Vue bureau (100%)",
    maximize: "Plein écran",
    restore: "Quitter le plein écran",
    popupMode: "Mode popup : les prochaines previews s'ouvriront dans une fenêtre séparée",
    openNewTab: "Ouvrir dans un nouvel onglet",
    close: "Fermer",
    mockup: "Maquette",
  },
  // ── Réglages d'interface (préférences d'ouverture) ──
  ui: {
    previewMode: {
      title: "IMAGES ET PREVIEWS",
      desc: "Ouvrir les images et les previews web dans une fenêtre popup du navigateur au lieu des fenêtres internes.",
      internal: "Modale interne",
      popup: "Popup",
      internalHint: "Previews et images s'ouvrent dans des fenêtres intégrées à Pi-Web.",
      popupHint: "Previews dans une popup unique réutilisée ; chaque image dans sa propre popup.",
    },
  },
  common: {
    cancel: "Annuler",
    download: "Télécharger",
    loading: "Chargement...",
    saved: "Enregistré",
    // Boutons de copie des clés API (onglet Clés API).
    copied: "✓ Copié",
    copy: "📋 Copier",
    // Repli quand le serveur renvoie une erreur sans message.
    requestFailed: "Échec",
    confirm: "Confirmer",
    none: "Aucun",
    on: "ACTIF",
    off: "INACTIF",
    zoomIn: "Zoom avant",
    zoomOut: "Zoom arrière",
    dialog: "Dialogue",
    close: "Fermer",
    // Fenêtre flottante : réintégrer la fenêtre dans l'interface.
    dock: "Réintégrer",
    openInNewWindow: "Ouvrir dans une nouvelle fenêtre",
    detach: "Détacher",
  },

  // ── Sélecteur de thème (ThemePicker) ──
  // Matrix = thème d'identité Pi-Web (vert néon historique), DÉFAUT.
  themes: {
    title: "THÈME",
    trigger: "Choisir le thème",
    mode: "Mode sombre ou clair",
    dark: "Sombre",
    light: "Clair",
    defaultBadge: "DÉFAUT",
    scanlines: "Scanlines",
    migrationNote: "Migration : un ancien thème ou accent est repris dans la famille équivalente de la bibliothèque holaf (vert → Matrix).",
    names: {
      matrix: "Matrix",
      corail: "Corail",
      ambre: "Ambre",
      emeraude: "Émeraude",
      turquoise: "Turquoise",
      amethyste: "Améthyste",
      neutre: "Neutre",
    },
  },
  // ── Activité en cours (ligne d'état du composer + StatusBar) ──
  activity: {
    inProgress: "En cours…",
    thinking: "En réflexion…",
    tool: "Exécute un outil…",
    generating: "Génère la réponse…",
    // Travail délégué (tool `delegate`) : la session principale est muette
    // pendant tout le run du sous-agent, ce libellé est la source honnête.
    delegating: "Délégation en cours…",
    // Silence du run PRINCIPAL au-delà du seuil du watchdog (App.tsx, 60 s).
    stalled: "sans activité depuis 60 s",
    stalledTooltip: "Aucun événement du run principal depuis 60 s — cliquez sur ABORT pour interrompre si besoin.",
    routingPrefix: "Routage : ",
    planning: "Planification",
    execute: "Exécution",
    review: "Revue",
    integrate: "Intégration",
    tooltip: "L'agent traite votre demande",
  },
  // ── Configuration du routage (RoutingConfigModal) ──
  routingModal: {
    // Le réglage « routage activé » n'a plus AUCUN contrôle ici : il est écrit
    // par l'interrupteur ROUTING de la barre du haut (une seule source de
    // vérité). Deux contrôles pour un même état pouvaient se contredire ;
    // cette indication est donc en LECTURE SEULE.
    enabledReadOnlyTitle: "Routage réglé depuis la barre du haut",
    enabledReadOnlyOn: "ACTIVÉ",
    enabledReadOnlyOff: "DÉSACTIVÉ",
    enabledReadOnlyHint:
      "Un seul contrôle pour cet état : l'interrupteur ROUTING de la barre du haut. Il n'est pas modifiable ici — deux contrôles pourraient se contredire et l'interrupteur doit toujours décrire ce qui route réellement.",
    enabledReadOnlyEffectiveOff:
      "Le routage ne s'applique qu'en mode harness : tant que l'interrupteur est éteint, rien n'est routé (les réglages ci-dessous sont conservés).",
    thinkingLabel: "Niveau de réflexion",
    thinkingDefaultOption: "— Défaut (réflexion du mode) —",
    summaryModelDefault: "modèle par défaut",
    // Repli EXPLICITE d'une catégorie sans modèle : le modèle par défaut du
    // projet (`projectModes[<id>].code.modelId`, celui du sélecteur), nommé.
    emptyCategoryFallback: (model: string) => `Vide → modèle par défaut : ${model}`,
    emptyCategoryFallbackActive: (model: string) => `Vide → modèle par défaut : ${model} (appliqué)`,
    emptyCategoryNoDefault:
      "Aucun modèle par défaut défini — cette catégorie ne peut pas fonctionner",
    summaryWithThinking: (model: string, thinking: string) => `${model} · réflexion ${thinking}`,
    summaryDefaultThinking: (model: string) => `${model} · réflexion du mode`,
    saved: "Routage enregistré",
    saveError: "Échec de l'enregistrement du routage",
    thinkingLevels: {
      off: "désactivée",
      minimal: "minimale",
      low: "faible",
      medium: "moyenne",
      high: "élevée",
      xhigh: "très élevée",
      max: "maximale",
    },
    // ── Classifieur de triage optionnel (chat ou System One) ──
    // Le paragraphe explicatif de System One contient du balisage
    // (<strong>, <code>clef</code>) : il est découpé en fragments assemblés
    // par le composant autour des balises — même découpage en EN.
    classifier: {
      typeAria: "Type de classifieur de triage",
      optionChat: "Chat — le modèle répond un JSON de triage",
      optionSystemOne: "System One — décision native (choix + probabilité)",
      noneLabel: "— Aucun (triage heuristique) —",
      systemOneModelLabel: "Modèle de décision (System One)",
      systemOneHint1: "Modèle de",
      systemOneHint2: "décision",
      systemOneHint3: "(par ex.",
      systemOneHint4:
        "chez Ollama Cloud, en direct ou via Switchy). Il ne rédige aucun texte : il rend une catégorie, une probabilité de risque et une confiance en une seule passe. Laisse « aucun » pour garder le tri heuristique.",
      systemOneThreshold: "Seuil de confiance (System One)",
      systemOneThresholdHint:
        "Plus bas = plus de décisions prises par le modèle. Un choix à 4 options a une confiance naturellement basse ; le seuil de risque protège indépendamment.",
      chatModelLabel: "Modèle du classifieur chat",
      // Libellé du sélecteur de type (préfixé par 🔎 dans le composant).
      typeLabel: "Classifieur de triage (optionnel)",
      // En-tête du champ de modèle System One (préfixée par 🧩).
      systemOneModelTitle: "Modèle de décision (System One)",
      // Aide sous le sélecteur de modèle chat.
      chatHint:
        "Modèle cheap optionnel pour le triage. Laisse « aucun » pour utiliser le tri heuristique par signaux (toujours utilisé en repli si le classifieur échoue).",
    },
    // ── Seuils (curseurs) de la modale de routage ──
    thresholds: {
      reviewRiskTitle: "Seuil de risque (review)",
      reviewRiskHint: "Au-delà de ce score de risque, la tâche est forcée en relecture.",
      minConfidenceTitle: "Confiance minimale",
      minConfidenceHint:
        "Confiance minimale pour accepter une décision de triage (sinon repli standard).",
      // Bornes des curseurs (valeurs 0 % / 100 %).
      never: "0% (jamais)",
      always: "100% (toujours)",
      permissive: "0% (permissif)",
      strict: "100% (strict)",
    },
    // ── « Appliquer ce routage à d'autres projets » ──
    // Action LARGE qui ÉCRASE des configurations : libellé explicite, portée
    // choisie, prévisualisation chiffrée et confirmation obligatoire.
    apply: {
      open: "🌐 Appliquer à d'autres projet(s)…",
      title: "APPLIQUER CE ROUTAGE À D'AUTRES PROJETS",
      intro:
        "Le routage est propre à chaque projet. Cette action recopie les réglages ci-dessus et ÉCRASE le routage des projets choisis. Seul le routage est copié : le mode, le modèle de mode et les agents de chaque projet ne sont pas touchés.",
      scopeLabel: "Appliquer à",
      scopeAll: "Tous les projets",
      scopeAllExceptCurrent: "Tous les projets, sauf le projet courant",
      scopeLinked: "Le projet courant et ses sous-projets liés",
      scopeSelected: "Seulement les projets cochés ci-dessous",
      previewLoading: "Calcul des projets concernés…",
      // Marqueur du projet source (celui dont le routage est copié).
      currentBadge: "courant",
      targetsTitle: (n: number) => `${n} projet(s) vont recevoir ces réglages :`,
      unchangedCount: (n: number) => `${n} projet(s) resteront inchangés.`,
      skippedLine: (name: string) => `${name} — non modifié`,
      noTargets: "Aucun projet ne serait modifié avec cette portée.",
      notLinked: "Le projet courant n'est pas un projet lié : il n'a pas de sous-projets.",
      warningsTitle: "Modèles introuvables dans la bibliothèque",
      warningLine: (model: string, field: string) =>
        `« ${model} » (${field}) → repli sur le modèle par défaut, la configuration n'est pas cassée`,
      confirmLabel: (n: number) => `Je comprends que le routage de ${n} projet(s) sera écrasé`,
      applyButton: (n: number) => `Écraser ${n} projet(s)`,
      applying: "Application…",
      cancel: "Annuler",
      close: "Fermer",
      error: "Échec de l'application du routage",
      success: (n: number) => `${n} projet(s) mis à jour`,
      fields: {
        trivial: "Trivial",
        standard: "Standard",
        complex: "Complexe",
        review: "Relecture",
        classifierModelId: "classifieur chat",
        systemOneModelId: "modèle System One",
      },
    },
  },

  // ── Sidebar ──
  sidebar: {
    deleteProject: "Supprimer le projet",
    projects: "PROJETS",
    commands: "COMMANDES",
    commandTips: {
      newSession: "Nouvelle session",
      compactContext: "Compacter le contexte",
      clearScreen: "Effacer l'écran",
      reviewMode: "Basculer le mode REVUE",
      returnToHome: "Revenir à l'accueil",
      showHelp: "Afficher l'aide",
    },
    // ── Bloc « projet actuel » + dropdown de sélection (remplace la liste complète) ──
    switchProject: "Changer de projet",
    searchProject: "Rechercher un projet…",
    noProjects: "Aucun projet",
    // ── Conversations passées (LOT E1 — consultation lecture seule) ──
    pastConversations: "Conversations",
    pastConversationsHint: "Consulter les conversations passées de ce projet (lecture seule)",
    searchConversation: "Rechercher une conversation…",
    refreshConversations: "Actualiser la liste",
    loadingConversations: "Chargement…",
    noConversations: "Aucune conversation passée",
    noConversationMatch: "Aucun résultat",
    untitledConversation: "Conversation sans titre",
    messageCount: (n: number) => `${n} message${n > 1 ? "s" : ""}`,
    // Menu contextuel du placeholder lié (projet storage "linked").
    linkedMenu: {
      menuHint: "Projet lié — cliquez pour gérer les sous-projets",
      linkProject: "Lier un projet…",
      // Renommage du projet lié (saisie inline dans le même menu).
      rename: "Renommer",
      renameTitle: (name: string) => `Renommer « ${name} »`,
      renameLabel: "Nom du projet",
      renamePlaceholder: "Nom du projet",
      renameSave: "Enregistrer",
      renameEmpty: "Le nom ne peut pas être vide",
      renameTooLong: (max: number) => `Le nom doit comporter au maximum ${max} caractères`,
      renameDuplicate: "Un autre projet porte déjà ce nom",
      renameError: (m: string) => `Échec du renommage : ${m}`,
      pickTitle: (name: string) => `Lier un projet à « ${name} »`,
      pickBack: "Retour",
      unlinkSection: "Délier",
      linkError: (m: string) => `Échec de la liaison : ${m}`,
      unlinkError: (m: string) => `Échec du déliage : ${m}`,
      // Multi-appartenance autorisée : on signale un projet déjà regroupé
      // ailleurs au lieu de le masquer silencieusement de la liste.
      linkedElsewhereBadge: (n: number) => `lié ×${n}`,
      linkedElsewhereHint: (name: string, n: number) =>
        `« ${name} » est déjà regroupé dans ${n} autre(s) projet(s) lié(s). L'ajouter ici créera une appartenance multiple.`,
      // Case de la liste des candidats (cochée par défaut) : masque les projets
      // déjà membres d'un AUTRE groupe lié — décochée, ils réapparaissent avec
      // le badge « lié ×N ». Le libellé décrit l'effet de l'état COCHÉ.
      hideAlreadyLinked: "Masquer les projets déjà liés à un groupe",
      hiddenCount: (n: number) => `${n} masqué${n > 1 ? "s" : ""}`,
      allHidden:
        "Aucun projet éligible hors groupes liés — décochez la case pour afficher les projets déjà liés.",
      noMatch: "Aucun résultat",
    },
    streaming: "Diffusion en cours",
    streamingStalled: "Diffusion bloquée",
    sessionActive: "Session active",
    // updateBadge : fallback du badge de version pi-agent (bouton cbm : cf. updateNow).
    updateBadge: "nouveau !",
    // Mise à jour à chaud du SDK pi-agent (modale UpdateAgentModal).
    updateConfirmTitle: "Mettre à jour pi-agent ?",
    updateConfirmBody: (latest: string, current: string) =>
      `Version ${latest} disponible (installée : ${current}). ⚠️ Un audit préalable est recommandé : vérifier le changelog, les breaking changes et les nouveaux tools avant de monter. La mise à jour installe la dernière version, persiste le pin et redémarre Pi-Web.`,
    updateAuditFirst: "Auditer d'abord (recommandé)",
    updateNow: "Mettre à jour maintenant",
    updatingTo: (v: string) => `Mise à jour vers ${v}... redémarrage en cours`,
    updateSuccess: (v: string) => `Mise à jour vers ${v} réussie — redémarrage en cours, reconnexion automatique.`,
    updateFailed: "Échec de la mise à jour",
    updateBreakingTitle: "Ruptures connues sur ce saut de version",
    updateBreakingAck: "Je reconnais ces ruptures connues et je souhaite mettre à jour malgré tout.",
  },

  // ── Conversation passée (LOT E1 — lecture seule) ──
  pastConversation: {
    title: "CONVERSATION PASSÉE",
    bannerTitle: "Consultation — lecture seule",
    bannerBody: "Conversation passée : le chat courant n'est pas modifié. Aucun message ne peut être envoyé ici.",
    back: "Revenir au chat courant",
    loading: "Chargement de la conversation…",
    loadError: "Échec du chargement de la conversation",
    retry: "Réessayer",
    empty: "Cette conversation ne contient aucun message affichable.",
  },

  // ── Design ──
  design: {
    namePrompt: "Nom du design :",
    title: "PROJETS DE DESIGN",
    loading: "Chargement...",
    retry: "Réessayer",
    empty: "Aucun design pour le moment.",
    new: "+ Nouveau design",
    import: "📥 Importer depuis le projet",
    importFailed: "Échec de l'import",
    createFailed: "Échec de la création",
    loadListFailed: "Impossible de charger les designs",
    loadFailed: "Échec du chargement du design",
    saveFailed: "Échec de l'enregistrement",
    // Barre d'outils de l'éditeur de design
    toolbar: {
      back: "← Retour",
      backTitle: "Retour à la liste des designs",
      undo: "Annuler",
      redo: "Rétablir",
      save: "Enregistrer",
      preview: "Aperçu",
      sendToChat: "Envoyer le design au chat",
      export: "Exporter",
      exportTitle: "Exporter HTML/CSS",
    },
    // Modale d'export HTML/CSS
    exportModal: {
      title: "EXPORT DESIGN",
      copiedHtml: "HTML copié !",
      copiedCss: "CSS copié !",
      copyFailed: "Échec de la copie",
      copyHtml: "Copier HTML",
      copyCss: "Copier CSS",
      downloadHtml: "Télécharger .html",
      documentTitle: "Design exporté",
    },
  },

  // ── Welcome View ──
  welcome: {
    title: "PI-WEB",
    subtitle: "Interface web pour l'agent de codage Pi",
    piWeb: "Pi-Web",
    piSdk: "Pi SDK",
    node: "Node",
    checkingUpdates: "Vérification des mises à jour...",
    updateAvailable: (v: string) => `Mise à jour disponible : v${v}`,
    upToDate: "À jour",
    checkForUpdates: "Vérifier les mises à jour",
    failedToLoad: "Échec du chargement du statut",
    failedToLoadProjects: "Échec du chargement des projets",
    extensions: "EXTENSIONS",
    projects: "PROJETS",
    noProject: "Aucun projet pour l'instant.",
    addFirstProject: "+ Ajouter votre premier projet",
    sessions: (n: number) => `${n} session${n > 1 ? "s" : ""}`,
    projectsCount: (n: number) => `${n} projet${n > 1 ? "s" : ""}`,
    selectProject: "Sélectionnez un projet pour commencer",
    addBtn: "AJOUTER",
    issuesWarning: (n: number) => `${n} extension${n > 1 ? "s" : ""} non installée${n > 1 ? "s" : ""} — Paramètres → Extensions & Compétences → Recharger la session`,
    shortcutSettings: "Paramètres",
    shortcutAbort: "Annuler",
  },

  // ── Model Quick Switch ──
  modelSwitch: {
    code: "Modèle par défaut",
    harness: "ROUTING",
    // Infobulles des pictogrammes de capacités (liste des modèles).
    visionTitle: "Vision",
    reasoningTitle: "Raisonnement",
    contextWindowTitle: "Fenêtre de contexte",
    // Avertissement « contexte trop grand » : la phrase contient un <strong>,
    // d'où trois fragments assemblés par le composant (même découpage en EN).
    compactTooLarge1: "Ce modèle a une",
    compactTooLarge2: "fenêtre de contexte plus petite",
    compactTooLarge3: "que la taille de votre conversation actuelle.",
    // Modale de confirmation de compaction (« CONTEXT TOO LARGE »).
    compactTitle: "CONTEXTE TROP GRAND",
    currentContext: "Contexte actuel :",
    newWindow: "Fenêtre du nouveau modèle :",
    compactAdvice:
      "Vous pouvez d'abord compacter la conversation pour qu'elle tienne dans la fenêtre plus petite, en préservant les informations clés.",
    compactAndSwitch: "COMPACTER ET CHANGER",
    // Erreur levée si aucun projet n'est actif au moment d'enregistrer le routage.
    noActiveProject: "Aucun projet actif",
    // État vide du menu déroulant (liste des modèles).
    noModels: "Aucun modèle configuré",
    thinkingByModel: "Niveau de réflexion par défaut pour ce modèle",
    thinkingDefault: "— Défaut —",
    // ── Contrôle unique de la barre du haut : interrupteur ROUTING + sélecteur ──
    // Libellé : « ROUTING » nomme le contrôle, « · actif » n'apparaît qu'allumé.
    routingOn: "ROUTING · actif",
    routingOff: "ROUTING",
    routingEnable: "Activer le routage — les 4 catégories décident du modèle",
    routingDisable: "Désactiver le routage — le sélecteur de modèle décide",
    routingSwitchAria: "Routage",
    // Kill switch GLOBAL coupé côté serveur : l'interrupteur est alors désactivé
    // (l'utilisateur ne peut rien y faire, il doit le savoir).
    routingBlockedGlobal:
      "Routage désactivé globalement par la configuration du serveur (ROUTING_ENABLED=false) — l'interrupteur est sans effet, rien n'est routé.",
    routingToggleError: "Bascule du routage impossible — l'interrupteur affiche l'état réel",
    // Marqueur VISIBLE (pas seulement une info-bulle) quand le serveur a coupé
    // le routage : l'interrupteur est désactivé et l'utilisateur doit le voir.
    routingBlockedShort: "désactivé par le serveur",
    routingConfig: "Configurer le routage",
    // Sélecteur GRISÉ quand le routage décide (visible, non cliquable).
    selectorLockedByRouting:
      "Le routage décide du modèle — désactivez ROUTING pour choisir manuellement",
    selectorHint: "Modèle par défaut : c'est lui qui décide (mode code) et le repli d'une catégorie de routage vide",
    // Repli SIGNALÉ : le `modelId` du mode pointe un modèle qui n'existe plus
    // dans la bibliothèque ⇒ le sélecteur retombe sur un autre modèle.
    modeModelFallback: (model: string) =>
      `Modèle du mode introuvable — repli sur ${model}`,
    modeModelFallbackShort: "repli",
    modelSwitchError: (detail: string) =>
      `Changement de modèle refusé${detail ? ` — ${detail}` : ""}`,
  },

  // ── Model Library ──
  modelLibrary: {
    providers: "FOURNISSEURS",
    models: "MODÈLES",
    connected: "✓ CONNECTÉ",
    error: "✗ ERREUR",
    untested: "? NON TESTÉ",
    type: "TYPE",
    name: "NOM",
    cancel: "ANNULER",
    available: "DISPONIBLES",
    selected: "SÉLECTIONNÉS",
    update: "RECHERCHER",
    noMatches: "Aucun résultat",
    allAdded: "Tous les modèles déjà ajoutés",
    manualAdd: "Ajout manuel",
    manualAddPlaceholder: "Identifiant exact du modèle (ex. databricks-claude-sonnet-5-5)",
    manualAddButton: "+ Ajouter",
    manualAddDuplicate: (id: string) => `Le modèle « ${id} » est déjà dans la bibliothèque pour ce fournisseur`,
    noSelected: "Aucun modèle sélectionné",
    addSelected: "Ajouter la sélection",
    removeSelected: "Retirer la sélection",
    rescan: "Re-scan des fournisseurs",
    clickUpdate: "Cliquez sur RECHERCHER pour scanner",
    title: "BIBLIOTHÈQUE DE MODÈLES",
    loading: "Chargement...",
    modelsAdded: "✓ Modèles ajoutés",
    errorPrefix: "ERREUR : ",
    test: "TEST",
    testing: "Test…",
    testSavedConfig: "Teste la configuration enregistrée",
    testDraftConfig: "Teste la configuration saisie (clé non encore enregistrée comprise)",
    testSuccess: (n: number, s: number) => `✓ Connecté — ${n} modèle${n > 1 ? "s" : ""} · ${s.toFixed(1).replace(".", ",")} s`,
    testFailure: (message: string) => `✗ Échec — ${message}`,
    apiKeyStoredPlaceholder: "•••••••• (clé enregistrée)",
    apiKeyKeepHint: "Laissez vide pour conserver la clé actuelle",
    addProvider: "AJOUTER UN FOURNISSEUR",
    editProvider: "MODIFIER LE FOURNISSEUR",
    save: "ENREGISTRER",
    add: "AJOUTER",
    baseUrl: "URL DE BASE",
    apiKey: "CLÉ API",
    maxConcurrentCalls: "APPELS SIMULTANÉS",
    maxConcurrentCallsHelp: "Nombre d'appels LLM menés en parallèle vers ce fournisseur ; les appels en trop attendent leur tour. Défaut : 3.",
    maxConcurrentCallsError: (max: number) => `Entrez un entier entre 1 et ${max}.`,
    myProvider: "Mon fournisseur",
    filterModels: "Filtrer les modèles par nom...",
    filter: "filtrer :",
    vision: "Vision",
    audio: "Audio",
    reasoning: "Raisonnement",
    overrideAuto: "Auto",
    overrideYes: "Oui",
    overrideNo: "Non",
    capabilitiesHelp: "Auto = détection automatique · Oui/Non = forcé manuellement (utile quand la détection échoue, ex. modèles GLM avec vision)",
    contextWindow: "Fenêtre de contexte",
    ctx: "Ctx :",
    maxOut: "Sortie max :",
    // Indication du PLAFOND DE SORTIE affichée sous la case « sortie max ».
    // Les valeurs viennent du serveur (backend/src/pi/output-cap.ts).
    outputCap: {
      title: "PLAFOND DE SORTIE",
      window: (n: string) => `Fenêtre de contexte : ${n}`,
      marginAuto: (n: string) => `Marge automatique : ${n}`,
      marginSet: (n: string) => `Marge réglée : ${n}`,
      cap: (n: string) => `Plafond (fenêtre − marge, entrée vide) : ${n}`,
      effective: (n: string) => `Maximum effectif : ${n}`,
      clamped: (n: string) => `plafonné à ${n}`,
      windowUnknown: "Fenêtre inconnue — pas de plafond",
      noMax: "Aucune sortie max déclarée (le fournisseur décide)",
      perRequest: "La limite réelle change à chaque requête : fenêtre − ce que la conversation occupe déjà.",
      marginLink: "Marge réglable dans Réglages → Général → ⤒ PLAFOND DE SORTIE",
      marginLinkButton: "Régler la marge de sortie →",
    },
    saveInline: "Enregistrer",
    cancelInline: "Annuler",
    hint: "★ = modèle par défaut · 👁️ vision · 🧠 raisonnement · ✎ modifier contexte/jetons max",
    noProvidersAdd: "Aucun fournisseur configuré. Ajoutez-en un pour commencer.",
    connectionFailed: "Échec de la connexion",
    scanned: (n: number, m: number, u: number) => `✓ ${n} fournisseur(s) analysé(s), ${m} modèle(s) trouvé(s)${u > 0 ? `, ${u} mis à jour` : ''}`,
  },

  // ── CBM Stats (C2) ──
  cbmStats: {
    title: "STATISTIQUES DE CODE",
    refresh: "Rafraîchir",
    selectAll: "Tout",
    selectAllBtn: "Tout sélectionner",
    selectedCount: (n: number, total: number) => `${n}/${total} projet${n > 1 ? "s" : ""} sélectionné${n > 1 ? "s" : ""}`,
    analyzing: "Analyse en cours...",
    scanning: "Scan des fichiers du projet...",
    codeFiles: "Fichiers code",
    codeLines: "Lignes de code",
    totalLines: "Lignes total",
    size: "Taille projet",
    blankLines: "Lignes vides",
    config: "Config",
    languages: "Langages",
    topFiles: "Top fichiers",
    lines: "lignes",
    filesCount: (lang: string, n: number) => `${lang} (${n} fichier${n > 1 ? "s" : ""})`,
    catCode: "Code",
    catAsset: "Asset",
    catConfig: "Config",
    catAll: "Tout",
    search: "Rechercher…",
    colFile: "Fichier",
    colType: "Type",
    colLines: "Lignes",
    colSize: "Taille",
    moreFiles: (n: number) => `${n} fichiers supplémentaires (filtrer pour affiner)`,
    error: "Erreur",
    noAccessible: "Aucun projet accessible",
  },

  // ── Graph 3D (C2) ──
  graph3d: {
    title: "GRAPHE 3D DU CODE",
    serverNotRunning: "— Serveur non démarré. Lancez une session Pi pour indexer le projet.",
    openNewTab: "Ouvrir dans un nouvel onglet (direct)",
    reload: "Recharger",
    close: "Fermer",
    loading: "Chargement du graphe 3D...",
    notAvailable: "⚠ Serveur de graphe indisponible",
    notAvailableDesc: "Le binaire codebase-memory-mcp doit être en cours d'exécution pour afficher le graphe 3D.\n\nIl démarre automatiquement quand vous ouvrez une session de chat Pi.\n\nSi le binaire n'est pas encore installé, il sera téléchargé au premier démarrage (~15 Mo).",
    retry: "Réessayer",
    iframeTitle: "Graphe 3D du code",
  },

  // ── Add Project ──
  addProject: {
    title: "Ajouter un projet",
    name: "Nom",
    storage: "Stockage",
    local: "Local",
    ssh: "SSH",
    versioning: "Versionnement",
    git: "Git",
    standalone: "Autonome",
    gitProvider: "Fournisseur",
    github: "GitHub",
    gitlab: "GitLab",
    other: "Autre",
    remote: "URL distante",
    create: "CRÉER",
    cancel: "ANNULER",
    smbNas: "SMB/NAS",
    newProject: "+ NOUVEAU PROJET",
    step: (n: number, total: number) => `Étape ${n}/${total}`,
    parentDirectory: "Dossier parent",
    parentDirectoryHint: "(optionnel — défaut : /projects)",
    willCreate: (dir: string, name: string) => `Créera : ${dir}/${name}`,
    linked: "Lié",
    linkedDescription: "Regroupe plusieurs projets locaux en un espace de travail unique — le LLM travaille dans les dossiers des sous-projets, et chaque projet garde son git (commit/push séparés).",
    linkedSelectHint: "Sélectionnez au moins 2 projets locaux à lier",
    linkedSelectedCount: (n: number) => `${n} projet(s) sélectionné(s) — minimum 2`,
    linkedNoCandidates: "Aucun projet local disponible à lier (créez d'abord les sous-projets).",
    namePlaceholder: "(nom)",
    inputNamePlaceholder: "mon-super-projet",
    sshUserPlaceholder: "root",
    gitRemotePlaceholder: "https://github.com/user/repo.git",
    gitBranchPlaceholder: "main",
    sshConfiguration: "CONFIGURATION SSH",
    host: "Hôte",
    port: "Port",
    username: "Nom d'utilisateur",
    sshKeyPath: "Chemin de clé SSH (optionnel)",
    remoteWorkingDirectory: "Répertoire de travail distant",
    smbNasConfiguration: "CONFIGURATION SMB / NAS",
    sharePath: "Chemin de partage",
    mountPoint: "Point de montage",
    password: "Mot de passe",
    gitConfiguration: "CONFIGURATION GIT",
    defaultBranch: "Branche par défaut",
    gitDescription: "Pi gérera le pull/push/sync pour ce projet.",
    standaloneDescription: "Aucune intégration Git. Les fichiers sont gérés manuellement.",
    summary: "RÉSUMÉ",
    pathLabel: "Chemin :",
    back: "RETOUR",
    next: "SUIVANT",
    errNameRequired: "Le nom du projet est requis",
    errRemoteWorkingDirRequired: "Le répertoire de travail distant est requis",
    errMountPointRequired: "Le point de montage est requis",
    errGitRemoteRequired: "L'URL du dépôt git est requise",
    createFailed: "Échec de la création du projet",
    conflictWarning: (dir: string) => `Le répertoire "${dir}" n'est pas vide. Cloner un dépôt ici peut causer des conflits.`,
    gitToken: "Jeton d'accès (optionnel)",
    gitTokenHint:
      "Enregistré (chiffré) pour l'hôte du dépôt AVANT le clone. Obligatoire pour un dépôt privé ; laissez vide pour un dépôt public.",
    gitTokenPlaceholderGitlab: "glpat-xxxxxxxxxxxxxxxxxxxx",
    gitTokenPlaceholderGithub: "ghp_xxxxxxxxxxxxxxxxxxxx",
    gitTokenPlaceholderGeneric: "jeton d'accès",
    errGitTokenSaveFailed: "Échec de l'enregistrement du jeton — le projet n'a pas été créé",
    gitBranchAuto: "branche par défaut",
    gitBranchHint:
      "Laissez vide pour utiliser la branche par défaut du dépôt distant (main, master, develop…).",
  },

  // ── Delete Project ──
  deleteProject: {
    title: "SUPPRIMER LE PROJET",
    localProject: "📁 Projet local",
    remoteProject: "🌐 Projet distant",
    project: "📁 Projet",
    intro: "Cette action retire le projet de Pi-Web.",
    chooseCarefully: "Choisissez avec soin :",
    chooseCarefullyRest: "vous pouvez conserver les fichiers ou les supprimer définitivement.",
    remoteNotAffected: "Le contenu distant ne sera PAS affecté",
    remoteNotAffectedRest: "(les dépôts GitHub, serveurs SSH et partages SMB restent intacts).",
    cancel: "ANNULER",
    deleteKeepFiles: "Supprimer le projet",
    keepFilesSuffix: "— conserver les fichiers",
    deleteWithFiles: "Supprimer le projet + fichiers",
    permanentSuffix: "— définitif",
    remoteSafetyNote:
      "💡 Le contenu distant est toujours préservé. Seule la configuration locale du projet est supprimée.",
  },

  // ── Commit & Push ──
  commitPush: {
    linkedTitle: "Projet lié — un commit par sous-projet",
    linkedHint: "Les messages de commit seront générés séparément par l'IA pour chaque dépôt lors du push.",
    linkedSkipped: "aucune modification",
    linkedError: "échec",
    linkedPushAll: "Commit & Push tous les dépôts",
    linkedResult: "Résultat par dépôt",
    linkedNothing: "Aucun dépôt n'a de modifications à committer.",
    generate: "Générer IA",
    push: "POUSSER",
    pushing: "POUSSÉ...",
    commitMode: "mode commit",
    session: "session",
    registry: "registre",
    aiDisabled: "Commit IA désactivé — aucun modèle configuré",
    pushedOk: "Modifications poussées avec succès !",
    nothingPushed: "Rien n'a été poussé vers le dépôt distant",
    closingSoon: "Fermeture dans un instant — survolez la fenêtre pour la garder ouverte",
    closeCancelled: "Fermeture annulée — la fenêtre reste ouverte",
    header: "POUSSER VERS LE DÉPÔT",
    analyzing: "Analyse des modifications…",
    changesDetected: "MODIFICATIONS DÉTECTÉES",
    nothingToCommit: "Rien à committer localement. Les commits existants seront poussés.",
    moreFiles: (n: number) => `+${n} fichiers de plus`,
    subjectLabel: "SUJET",
    subjectPlaceholder: "Mise à jour : modifications",
    bodyLabel: "CORPS (optionnel)",
    bodyPlaceholder: "Description détaillée des modifications…",
    willStage: "Toutes les modifications seront indexées, commitées puis poussées vers",
    stagedCount: (n: number) => `${n} indexé(s)`,
    modifiedCount: (n: number) => `${n} modifié(s)`,
    createdCount: (n: number) => `${n} nouveau(x)`,
    deletedCount: (n: number) => `${n} supprimé(s)`,
    aiGenerated: "✓ IA générée",
    aiGenerate: "Générer avec l'IA",
    aiFallback: "L'IA n'a pas pu générer de message. Utilisation du message par défaut.",
    subjectRequired: "Le sujet est requis",
    // Résultat par dépôt (projet lié) + génération IA
    linkedResultCount: (count: number, ahead: number) =>
      `${count} changement(s) · ${ahead} en avance`,
    noModel: "Aucun modèle configuré — ajoutez-en un dans la bibliothèque de modèles",
    generatingWith: (provider: string, modelId: string) =>
      `Génération du message de commit avec ${provider}/${modelId}...`,
    cancel: "ANNULER",
  },

  // ── Git Panel ──
  gitPanel: {
    linkedProjects: "Projets liés",
    pushAll: "Tout pousser",
    cbmUpdate: "Mettre à jour CBM",
    cbmUpdating: "Indexation CBM…",
    cbmUpdateTitle:
      "Réindexer le graphe CBM du projet courant (tous les sous-projets en mode lié)",
    cbmUpdateDone: (n: number) => `CBM à jour — ${n} dépôt(s) indexé(s)`,
    cbmUpdateFailed: "Échec de l'indexation CBM",
    refresh: "Actualiser le statut git",
    emptyLinked: "Aucun projet lié à afficher — ajoutez des sous-projets via le menu du projet lié.",
    pull: "Tirer",
    push: "Pousser",
    notRepo: "Pas un dépôt git",
    // ── Ligne compacte / détail (option A : dépliage auto selon l'état git) ──
    expandSection: "Déplier la section",
    collapseSection: "Replier la section",
    loading: "Chargement...",
    fetchError: "Échec du chargement du statut git",
    upToDate: "À jour",
    workingChanges: "Modifications en attente",
    lastFetch: "Fraîcheur du statut",
    // ── Vérification du DISTANT (fetch) : trois états distincts ──
    // « À jour » n'est affiché que si le distant a été consulté il y a peu.
    checkUpdates: "Vérifier les mises à jour",
    checkUpdatesTitle:
      "Interroger le distant et re-comparer maintenant (ignore le délai anti-rafale d'une minute)",
    checking: "Vérification du distant…",
    checkedAgo: (ago: string) => `Vérifié ${ago}`,
    upToDateChecked: (ago: string) => `À jour — distant consulté ${ago}`,
    notVerified: "Non vérifié",
    notVerifiedHint:
      "Le distant n'a pas été consulté — le statut peut être périmé. Utilisez « Vérifier les mises à jour ».",
    staleHint:
      "Le distant n'a pas été consulté récemment — utilisez « Vérifier les mises à jour ».",
    fetchReasonNoRemote: "aucun dépôt distant configuré",
    fetchReasonAuth: "identifiants requis",
    fetchReasonNetwork: "distant injoignable",
    fetchReasonTimeout: "le distant n'a pas répondu",
    fetchReasonOther: "échec de la vérification",
    fetchFailed: (reason: string) => `Non vérifié — ${reason}`,
    pushTitle: "Indexer tout → commit → push",
    pullTitle: "Récupérer les modifications distantes (git pull)",
    ahead: (n: number) => `${n} en avance`,
    behind: (n: number) => `${n} en retard`,
    modified: (n: number) => `${n} modifié${n > 1 ? "s" : ""}`,
    created: (n: number) => `${n} nouveau${n > 1 ? "x" : ""}`,
    deleted: (n: number) => `${n} supprimé${n > 1 ? "s" : ""}`,
    staged: (n: number) => `${n} indexé${n > 1 ? "s" : ""}`,
    conflicts: (n: number) => `${n} conflit${n > 1 ? "s" : ""}`,
    filesMore: (n: number) => `+${n} autres fichiers`,
    dirEmpty: "Dossier vide — prêt à cloner",
    dirNotEmpty: "Dossier non vide — clone impossible. Initialisez git puis ajoutez le dépôt distant.",
    cloneRepo: "Cloner le dépôt",
    gitInitRemote: "git init + ajouter le remote",
    timeNow: "à l'instant",
    timeMin: (n: number) => `il y a ${n} min`,
    timeHour: (n: number) => `il y a ${n} h`,
    timeDay: (n: number) => `il y a ${n} j`,
    forgetCredentials: "Oublier les identifiants",
    // La clé du store est le HOSTNAME : le libellé le dit explicitement.
    forgetCredentialsTitle: (host: string) =>
      `Supprime le jeton de ${host} — cela concerne TOUS les dépôts hébergés sur ${host}`,
    forgetCredentialsNone: (host: string) => `Aucun identifiant enregistré pour ${host} — rien à oublier`,
    credentialsForgotten: (host: string) =>
      `Identifiants oubliés pour ${host} — le prochain push vous les redemandera`,
    credentialsAlreadyEmpty: (host: string) => `Aucun identifiant n'était enregistré pour ${host}`,
    forgetHostAction: (host: string) => `Oublier les identifiants ${host}`,
    forgetHostTitle: (host: string) => `Efface le jeton de ${host} pour TOUS ses dépôts`,
    forgetHostConfirm: "Oublier pour tout l'hôte",
    forgetting: "Effacement…",
    forgetHostWarning: (host: string) =>
      `Le jeton est stocké par HÔTE, pas par dépôt : cette action efface les identifiants de ${host}. ` +
      `TOUS les dépôts hébergés sur ${host} (pas seulement celui-ci) redemanderont leurs identifiants au prochain push.`,
    forgetHostHint:
      "À utiliser quand le jeton doit changer (droits insuffisants, jeton révoqué…).",
  },

  // ── Git : erreurs de fetch (blindage anti-HTML) ──
  git: {
    sessionExpired: "Session expirée — recharge la page pour te reconnecter",
    serverError: (status: number) => `Erreur serveur (HTTP ${status})`,
    retry: "Réessayer",
    completedWithoutDetails: "Terminé — aucun détail renvoyé par le serveur",
    credentialsSaved: "Identifiants enregistrés — clique sur POUSSER pour réessayer",
    authLimitReached: (max: number) =>
      `identifiants demandés ${max} fois sans succès : lis le message ci-dessus (jeton invalide, dépôt en SSH, réseau) avant de réessayer`,
    // Modale « GIT AUTHENTICATION REQUIRED »
    auth: {
      title: "AUTHENTIFICATION GIT REQUISE",
      intro:
        "Le dépôt distant exige une authentification. Saisissez vos identifiants pour activer les opérations push/pull.",
      tokenRequired: "Le jeton d'accès est requis",
      usernameOptional: "NOM D'UTILISATEUR (OPTIONNEL)",
      usernameOptionalHint:
        "Laissez vide : Pi-Web choisit la valeur attendue par l'hôte (oauth2 pour GitLab, x-access-token pour GitHub) — un jeton d'accès n'a pas de nom d'utilisateur.",
      saveFailed: "Échec de l'enregistrement des identifiants",
      githubHint1: "GitHub exige un",
      githubPat: "jeton d'accès personnel (PAT)",
      githubHint2: "au lieu de votre mot de passe. Créez-en un sur",
      githubHint3: "(sélectionnez la portée",
      githubScopeRepo: "repo",
      githubHint4: ").",
      gitlabHint1: "GitLab exige un",
      gitlabToken: "jeton d'accès",
      gitlabHint2: "au lieu de votre mot de passe. Créez-en un sur",
      gitlabHint3: "(sélectionnez la portée",
      gitlabScope: "write_repository",
      gitlabHint4: ").",
      otherHint1: "La plupart des hébergeurs git exigent un",
      otherToken: "jeton",
      otherHint2: "au lieu du mot de passe de votre compte pour l'authentification HTTPS.",
      credsHint1:
        "Les identifiants sont enregistrés chiffrés (AES-256-GCM) dans le volume de données de Pi-Web (",
      credsFile: ".data/credentials.enc",
      credsHint2:
        ") — jamais dans le dépôt, jamais dans l'URL distante. Utilisez « Oublier les identifiants » dans le panneau Git pour les supprimer.",
      sshRemote1: "Ce dépôt utilise un distant",
      sshRemoteSsh: "SSH",
      sshRemote2: "(",
      sshRemote3: ").",
      sshTokenHint:
        "Un jeton ne peut être utilisé qu'en HTTPS. Basculez d'abord le distant, puis enregistrez votre jeton :",
      passwordLabel: "MOT DE PASSE / JETON",
      placeholderGithubUser: "votre-nom-github",
      placeholderGitlabUser: "votre-nom-gitlab",
      placeholderUser: "nom d'utilisateur",
      placeholderToken: "jeton ou mot de passe",
      patHint1: "Utilisez un PAT avec la portée",
      patScopeRepo: "repo",
      patHint2: "— classique ou fine-grained.",
      cancel: "ANNULER",
      save: "ENREGISTRER",
      saving: "ENREGISTREMENT...",
    },
    // Modale « GIT IDENTITY REQUIRED »
    identity: {
      title: "IDENTITÉ GIT REQUISE",
      intro:
        "Git a besoin de votre nom et de votre email pour créer des commits. Ils seront enregistrés dans la configuration du dépôt.",
      nameEmailRequired: "Le nom et l'email sont requis",
      saveFailed: "Échec de l'enregistrement de l'identité",
      nameLabel: "NOM",
      emailLabel: "EMAIL",
      save: "ENREGISTRER ET RÉESSAYER",
    },
  },

  // ── Panneau SKILLS (liste + éditeur de SKILL.md) ──
  skillsPanel: {
    title: "SKILLS",
    refresh: "Actualiser la liste",
    newSkill: "NOUVELLE",
    createTitle: "NOUVELLE SKILL",
    createName: "Nom (minuscules, chiffres, tirets)",
    createDescription: "Description (usage, déclencheurs…)",
    createBtn: "CRÉER",
    createHint: "Crée un dossier + SKILL.md dans ~/.pi/agent/skills/. Désactivée par défaut : la session suivante la chargera.",
    invalidName: "Nom invalide : minuscules a-z, chiffres et tirets uniquement (≤ 64 caractères, pas de « -- »).",
    descriptionRequired: "La description est requise.",
    empty: "Aucune skill installée dans ~/.pi/agent/skills.",
    noDescription: "(aucune description)",
    invalid: "⚠ Fiche invalide :",
    statusBundled: "LIVRÉE",
    statusEcosystem: "ÉCOSYSTÈME",
    statusGenerated: "GÉNÉRÉE",
    statusCustom: "PERSONNELLE",
    modified: "MODIFIÉE",
    modifiedTitle: "Cette copie diffère de sa version de référence (livrée ou écosystème).",
    enabled: "Activée — cliquer pour désactiver",
    disabled: "Désactivée — cliquer pour activer",
    edit: "Éditer la fiche",
    back: "Retour à la liste",
    save: "ENREGISTRER",
    saved: "✓ ENREGISTRÉ",
    restore: "RESTAURER L'ORIGINE",
    restoreConfirm: "CONFIRMER ?",
    restoreHintBundled: "Votre copie a divergé : la restaurer remplace votre version par la fiche livrée dans le dépôt Pi-Web.",
    restoreHintEcosystem: "Votre copie a divergé : la restaurer remplace votre version par la fiche d'origine de l'écosystème.",
    generatedLockedTitle: "SKILL GÉNÉRÉE — LECTURE SEULE",
    generatedLockedBody: "Écrite par l'outil CBM et réécrite à chaque mise à jour : toute modification serait perdue. Pour l'ignorer, désactivez-la plutôt.",
    reloadTitle: "Les fiches sont relues à la prochaine session de l'agent.",
    reloadNeeded: "Modifications enregistrées — rechargez la session pour les appliquer maintenant.",
    reload: "RECHARGER LA SESSION",
    reloading: "RECHARGEMENT…",
    reloaded: "✓ RECHARGÉE",
    dirty: "Modifications non enregistrées",
    noChanges: "Aucune modification",
    readOnly: "Lecture seule",
  },

  // ── Terminal ──
  terminal: {
    selectProject: "Sélectionnez un projet pour ouvrir un terminal...",
    processExited: (code: number) => `[Le processus s'est terminé avec le code ${code}]`,
    autoRestarting: "[Redémarrage automatique du terminal...]",
  },

  // ── File Explorer ──
  files: {
    title: "FICHIERS",
    explorer: {
      selectProject: "Sélectionnez un projet pour parcourir les fichiers...",
      selectFile: "Sélectionnez un fichier pour l'aperçu",
      referenceInPrompt: "Référencer ce fichier dans le prochain prompt",
      refLabel: "Réf",
      selectAll: "Tout sélectionner",
      upload: "Téléverser des fichiers",
      downloadSelected: "Télécharger la sélection",
      downloadFile: "Télécharger le fichier",
      refresh: "Actualiser",
      selectedCount: (n: number) => `${n} sélectionné${n > 1 ? "s" : ""}`,
      clear: "EFFACER",
      resize: "Redimensionner",
      edit: "MODIFIER",
      editTitle: "Modifier le fichier",
      save: "ENREGISTRER",
      saving: "ENREGISTREMENT...",
      saveTitle: "Enregistrer les modifications",
      cancel: "ANNULER",
      cancelTitle: "Annuler l'édition",
      browseFailed: "Échec du parcours du répertoire",
      loadFileFailed: "Échec du chargement du fichier",
      saveFailed: "Échec de l'enregistrement",
      uploadFailed: "Échec du téléversement",
    },
    browser: {
      refresh: "Actualiser",
      empty: "Répertoire vide",
      folderNamePlaceholder: "nom du dossier...",
      newFolder: "Nouveau dossier",
      selected: "Sélectionné",
      navigateToPick: "Naviguer pour choisir",
      browseFailed: "Échec du parcours du répertoire",
      createFolderFailed: "Échec de la création du dossier",
    },
  },

  // ── Mémoire (Lot M3) ──
  memory: {
    globalSectionTitle: "MÉMOIRE GLOBALE",
    globalSectionDesc: "Profil utilisateur : préférences et conventions valables dans tous les projets.",
    projectSectionTitle: "MÉMOIRE DU PROJET",
    projectSectionDesc: "Décisions et patterns du projet actif, réinjectés dans ses sessions.",
    noActiveProject: "Aucun projet actif — sélectionnez un projet pour gérer sa mémoire.",
    loading: "Chargement…",
    loadError: "Échec du chargement des mémoires",
    empty: "Aucune mémoire pour l'instant.",
    add: "Ajouter",
    edit: "Modifier",
    delete: "Supprimer",
    cancel: "Annuler",
    save: "ENREGISTRER",
    saving: "ENREGISTREMENT…",
    formNewTitle: "NOUVELLE MÉMOIRE",
    formEditTitle: "MODIFIER LA MÉMOIRE",
    titleLabel: "Titre",
    contentLabel: "Contenu",
    typeLabel: "Type",
    tagsLabel: "Tags",
    tagsHint: "séparés par des virgules",
    placeholderTitle: "Ex : Utilise pnpm plutôt que npm",
    placeholderContent: "Contenu détaillé de la mémoire…",
    placeholderTags: "build, docker, tests",
    typePreference: "Préférence",
    typeDecision: "Décision",
    typePattern: "Pattern",
    errTitleRequired: "Le titre est requis",
    errContentRequired: "Le contenu est requis",
    updatedLabel: "Modifiée",
    entriesCount: (n: number) => `${n} mémoire${n > 1 ? "s" : ""}`,
    confirmDelete: (title: string) => `Supprimer « ${title} » ?`,
    confirmYes: "Confirmer",
    feedbackSaved: "✓ Mémoire enregistrée",
    feedbackDeleted: "✓ Mémoire supprimée",
    errSave: "Échec de l'enregistrement de la mémoire",
    errDelete: "Échec de la suppression de la mémoire",
    warnRenameDuplicate: "Mémoire enregistrée, mais l'ancienne entrée n'a pas pu être supprimée : elle subsiste en doublon (nettoyable manuellement).",
    errSummaryProtected: "Suppression refusée : checkpoint de compaction (type « summary ») géré par l'extension compaction-checkpoint.",
  },

  // ── Rendu markdown (chat + explorateur) ──
  markdown: {
    loadExternalImage: "Cliquer pour charger l'image",
    imageLoadFailed: "Échec du chargement de l'image",
  },

  // ── Thinking Block ──
  thinkingBlock: {
    copy: "Copier",
    copied: "Copié !",
    thinking: "Réflexion",
  },
};
