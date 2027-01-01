// ── English translations ──────────────────────────────
export const en = {
  header: {
    newChat: "New Chat",
    connected: "Connected",
    offline: "Offline",
    settings: "Settings",
    graph3d: "Open 3D codebase graph",
    cbmStats: "CBM usage statistics",
    toggleTheme: "Toggle light/dark theme",
    returnToHome: "Return to home",
    openSidebar: "Open sidebar",
    closeSidebar: "Close sidebar",
    resizeSidebar: "Resize sidebar",
    hidePanel: (label: string) => `Hide ${label}`,
    showPanel: (label: string) => `Show ${label}`,
    standaloneTitle: (panel: string) => `PI-WEB STANDALONE - ${panel}`,
    closeStandalone: "Close ✕",
    closeRestore: "Close and restore to main window",
    preview: "Open preview",
    previewDisabled: "No preview available yet",
    previewLabel: "PREVIEW",
    // Header badge: number of projects streaming in the background.
    bgStreaming: (n: number) => `${n} bg`,
    // Header FAMILIES: panels (PI/TERM/FILES/SKILLS) are grouped in their own
    // container, distinct from tools (preview, CBM, stats).
    panelsGroup: "PANELS",
    toolsGroup: "TOOLS",
  },
  mobileMenu: {
    label: "More actions",
    panels: "PANELS",
    mode: "MODE",
    configRouting: "⚙ Configure routing",
  },
  chat: {
    thinking: "Thinking…",
    emptyTitle: "PI CODING AGENT",
    emptySubtitle: "Select or create a project to begin...",
    sessionActive: "Session active — type a message below to start",
    noModelSelected: "No model selected",
    timeoutError: "Interrupted: no model response for 5 min",
    thoughtFor: (dur: string) => `thought for ${dur}`,
    // ── Provider errors + automatic retries (C1/C2/C4) ──
    // A turn can fail N times in a row (SDK automatic retries): the thread
    // groups them into ONE card, with the last error explained in plain words.
    providerErrorTitle: "Provider error",
    providerErrorTitleAborted: "Generation interrupted",
    providerErrorTitleRequest: "Request rejected by the provider",
    providerErrorTitleUnknown: "Model error",
    providerErrorAttempts: (n: number, from: string, to: string) =>
      n > 1 ? `${n} attempts${from && to ? ` (from ${from} to ${to})` : ""}` : "1 attempt",
    providerErrorDetails: (n: number) => `Technical details — ${n} attempt${n > 1 ? "s" : ""}`,
    providerErrorAttemptLabel: (n: number) => `Attempt ${n}`,
    providerErrorNoDetail: "(no error message)",
    providerErrorRetry: "Retry",
    providerErrorRetryTitle: "Send the original message again",
    providerErrorRetryNoMessage: "Could not find the original message to send again.",
    providerRetriedOk: (n: number) =>
      `${n} failed attempt${n > 1 ? "s" : ""} before this answer — see details`,
    // INTERNAL provider error (5xx): nothing to fix on the user's side.
    providerErrorMessageServer: (model: string, provider: string, ref: string) =>
      `The model ${model || "selected"}${provider ? ` on ${provider}` : ""} returned an internal error${ref ? ` (ref: ${ref})` : ""}. This is on the provider side — try again in a few minutes.`,
    providerErrorMessageOverloaded: (_model: string, provider: string) =>
      `The service${provider ? ` ${provider}` : ""} is temporarily overloaded. Wait a few minutes and try again — nothing to fix on your side.`,
    providerErrorMessageRateLimit: (_model: string, provider: string) =>
      `The provider${provider ? ` ${provider}` : ""} is temporarily limiting requests. Try again in a minute.`,
    providerErrorMessageTimeout: (model: string, provider: string) =>
      `The model ${model || "selected"}${provider ? ` (${provider})` : ""} did not answer in time. Try again or select another model.`,
    providerErrorMessageAuth: (_model: string, provider: string) =>
      `Access denied by the provider${provider ? ` ${provider}` : ""}. Check this model's key or subscription in Settings.`,
    providerErrorMessageQuota: (_model: string, provider: string) =>
      `Quota exhausted at the provider${provider ? ` ${provider}` : ""}. Add credits or select another model.`,
    providerErrorMessageNetwork: (_model: string, provider: string) =>
      `Connection to the provider interrupted${provider ? ` (${provider})` : ""}. Check your network and try again.`,
    providerErrorMessageAborted: () => "Generation was interrupted before the answer.",
    providerErrorMessageBadRequest: (_model: string, _provider: string, _ref: string, detail: string) =>
      `The provider rejected the request${detail ? `: ${detail}` : ""}.`,
    providerErrorMessageUnknown: (_model: string, _provider: string, _ref: string, detail: string) =>
      `Something went wrong during generation${detail ? `: ${detail}` : ""}. You can try again.`,
    // ── Automatic retry banner (C4) ──
    retryScheduled: (attempt: number, max: number, seconds: number) =>
      `Retrying ${attempt}/${max} in ${seconds}s…`,
    retryInProgress: (attempt: number, max: number) => `Attempt ${attempt}/${max} in progress…`,
    // ── Day separator (date marker in the thread) ──
    loadEarlier: (n: number) => `Load ${n} earlier message${n > 1 ? "s" : ""}`,
    loadingEarlier: "Loading history…",
    streaming: "⚡ STREAMING",
    response: "🤖 RESPONSE",
    dropFiles: "DROP FILES HERE",
    abort: "ABORT",
    serverError: "Server error",
    send: "Send",
    showAll: "Show all",
    typeMessage: "Type your message... (Shift+Enter for newline)",
    queueMessage: "Queue message (steer)...",
    steer: "⇥ Steer",
    scrollToBottom: "Scroll to bottom",
    fullscreen: "Fullscreen",
    exitFullscreen: "Exit fullscreen",
    attachFiles: "Attach files",
    removeAttachment: "Remove attachment",
    collapseTool: "Collapse tool",
    // ── Tool call output preview (streaming) ──
    toolOutput: "Tool output",
    toolOutputChars: (chars: string) => `${chars} chars`,
    // ── ×N grouping of identical consecutive tool calls ──
    toolCallGrouped: (count: number) => `${count} identical consecutive calls`,
    // ── Tool unavailable in the current mode (SDK error “Tool X not found”) ──
    // Family inferred from the name: execution tool → harness mode (delegate);
    // “delegate” → code mode (work directly); otherwise → generic.
    toolUnavailableExecution: (name: string) => `⚠ Tool "${name}" unavailable in harness mode — the orchestrator must delegate`,
    toolUnavailableDelegate: (name: string) => `⚠ Tool "${name}" unavailable in code mode — do the work directly`,
    toolUnavailableGeneric: (name: string) => `⚠ Tool "${name}" unavailable in this mode`,
    // ── Sub-agent pseudo block (delegate tool, LOT 1) ──
    subAgent: "sub-agent",
    // ── LOT 2: live sub-agent activity ──
    subAgentActions: (n: number) => `${n} action${n > 1 ? "s" : ""}`,
    subAgentAttempt: (n: number) => `attempt ${n}`,
    subAgentExtract: "(excerpt)",
    subAgentCause: "cause",
    // ── Stalled run (still `running` with no subagent_end past the threshold) ──
    subAgentStuck: "no end (stalled)",
    // ── LOT 5.1: waiting for an LLM slot (concurrency limiter queue) ──
    subAgentQueued: "LLM queue",
    subAgentQueuedTitle: "Waiting for an LLM slot (simultaneous calls are limited) — the sub-agent will start as soon as a slot frees up",
    // ── LOT 1: sub-agent stop (per-run button + “Stop all”) ──
    subAgentStop: "Stop",
    subAgentStopTitle: "Stop this sub-agent",
    subAgentStopAll: "Stop all",
    subAgentStopAllTitle: "Stop all running sub-agents",
    // ── LOT 2: result message from a detached sub-agent ──
    subAgentResultLabel: "Sub-agent result",
    // ── BUILDFARM: autotest report (customType buildfarm_result) ──
    buildfarmResultLabel: "Buildfarm autotest",
    buildfarmResultDuration: (s: number) => `${s} s`,
    buildfarmVerdictGreen: "green",
    buildfarmVerdictRed: "red",
    buildfarmVerdictError: "error",
    // Collapsed header: number of agents in the batch, body size, statuses.
    subAgentResultCount: (n: number) => `${n} sub-agents`,
    subAgentResultSize: (lines: number, chars: number) => `${lines} line${lines > 1 ? "s" : ""} · ${chars} char${chars > 1 ? "s" : ""}`,
    subAgentStatusSuccess: "success",
    subAgentStatusError: "failure",
    subAgentStatusTimeoutInactivity: "timeout (inactivity)",
    subAgentStatusTimeoutGlobal: "timeout (global)",
    subAgentStatusAborted: "interrupted",
    subAgentStatusCancelled: "cancelled by user",
    // ── LOT 4: side-by-side columns for simultaneous sub-agents ──
    parallelSubAgents: (n: number) => `${n} sub-agents in parallel`,
    parallelSubAgentsOverflow: (n: number) => `horizontal scroll beyond ${n}`,
    // ── Bouton « copier » sur les blocs de code markdown ──
    copyCode: "Copy code",
    copied: "Copied ✓",
    // ── Keyboard hints (LOT 1): Ctrl+T toggles DISPLAY DETAILS (collapsible
    // blocks), NOT thinking; Shift+Tab = reasoning level (sent to the LLM).
    keyboardHints: "📎 Files · Esc abort · Ctrl+L Settings · Ctrl+T detail disp. · Shift+Tab think±",
    // ── Lot B: real-time robustness (WS queue + offline visibility) ──
    wsOffline: "Connection lost — reconnecting…",
    wsPendingMessages: (n: number) => `${n} message${n !== 1 ? "s" : ""} waiting to be sent`,
    wsQueueFull: "Message queue full — the last message was not transmitted",
    // ── Ajustement 2: massive history resync feedback ──
    historyResynced: (n: number) => `History resynced: ${n} message${n !== 1 ? "s" : ""}`,
    // ── Safety net 6210d1c: displayed content from local cache ──
    localCache: "Displaying from local cache — waiting for sync…",
    localCacheWriteFailed:
      "Local display cache disabled: the browser refused the writes. No conversation is lost — the thread is reloaded from the server; only the immediate display is slower.",
    localCacheEvicted: (n: number) =>
      `Local cache: ${n} other thread${n > 1 ? "s" : ""} evicted to stay within the maximum size (they will be reloaded from the server).`,
    // ── LOT 3: history timeline blocks ──
    toolResultLabel: "Tool result",
    bashExecutionLabel: "Command",
    bashExit: (code: number) => `exit ${code}`,
    bashCancelled: "cancelled",
    compactionLabel: "Compaction",
    compactionFreed: (n: number) => `${n} tokens of context freed`,
    compactionSummaryLabel: "Summary",
    // ── Label of the message sent to the MODEL when the user attaches files
    //    WITHOUT typing any text (cf. utils/attachment-message.ts).
    //    Function form (singular/plural): `names` = names joined by ", ".
    attachmentsOnly: {
      one: (names: string) => `[file attached without text: ${names}]`,
      many: (names: string) => `[files attached without text: ${names}]`,
    },
  },
  // ── Tool descriptions (C1) ──
  tools: {
    read: "Read a file",
    write: "Write a file",
    edit: "Edit a file",
    bash: "Executes",
    grep: "Search in code",
    glob: "Find files",
    find: "Find files",
    ls: "List files",
    webfetch: "Fetch a URL",
    websearch: "Web search",
    todowrite: "Update todo",
    analyze_file: "Analyze a file",
    git_status: "Git status",
    git_log: "Git log",
    git_diff: "Git diff",
    git_commit: "Commit",
    git_push: "Push",
    git_pull: "Pull",
    firecrawl_scrape: "Scrape",
    firecrawl_map: "Map a site",
    firecrawl_search: "Search",
    firecrawl_crawl: "Crawl",
    memory_store: "Memorize",
    memory_search: "Search memory",
    memory_list: "List memory",
    memory_delete: "Forget",
    delegate: "Delegate",
    lancer_autotest: "Start an autotest",
    arreter_autotest: "Stop the autotest",
    fallback: "Tool",
  },
  // ── Upload errors (C1) ──
  upload: {
    failed: "Upload failed",
    failedWith: (m: string) => `Upload failed: ${m}`,
    tooLarge: (s: string) => `File too large: ${s}`,
    imageTooLarge: (s: string) => `Image too large (>20MB) for vision analysis: ${s}`,
    maxFiles: "Maximum 10 files per message",
    waiting: (n: number) => `Waiting for ${n} file(s)...`,
    noData: "No attachment data returned",
  },
  // ── Application errors (C1) ──
  error: {
    renderError: "RENDER ERROR",
    retry: "RETRY",
    deleteProject: (m: string) => `Failed to delete project: ${m}`,
    deleteProjectDefault: "Failed to delete project",
    unexpectedServerResponse: "Unexpected server response",
    // ── Server errors, translated BY CODE (i18n/error-codes.ts) ──
    // EN = the server's reference text (the backend speaks English).
    server: {
      provider: {
        typeRequired: "type required",
        typeInvalid: "Unknown provider type.",
        typeImmutable: "type cannot be changed",
        maxConcurrentInvalid: "maxConcurrentCalls must be an integer between 1 and 100000",
        notFound: "Provider not found",
        urlInvalid: "Invalid URL: only http/https URLs with a valid hostname are allowed.",
        testBlockedPrivate:
          "Blocked address: private, loopback and link-local addresses are not allowed for this provider type.",
        testHttpError: "The provider responded with an HTTP error.",
        keyMissing: "API key required for Google Gemini",
        testFailed: "Connection to the provider failed (network, DNS or timeout).",
      },
      modelLibrary: {
        modeRequired: "mode is required for enabled/config/routing",
        modelUnknown: "Unknown model in library.",
        modelFieldsRequired: "providerId and modelId required",
        sourceProjectRequired: "sourceProjectId is required",
        routingRequired: "routing is required",
        noTargetProject: "No target project for this scope",
        routingApplyFailed: "Failed to apply routing",
      },
      sharedMemory: {
        authRequired:
          "Authentication required: local request, or a valid 'Authorization: Bearer <agent token>' header, or a valid 'X-API-Key: <librarian key>' header.",
        readFailed: "Internal error while reading memories.",
        notFound: "Memory not found.",
        contentRequired: "'content' is required and must be a non-empty string.",
        contentTooLarge: "'content' exceeds the maximum size of 20 KB.",
        bodyTooLarge: "Request body exceeds the maximum size of 20 KB.",
        typeInvalid:
          "'type' invalid. Accepted values: preference | decision | pattern. The \"summary\" type is reserved for internal checkpoints.",
        titleRequired: "'title' is required (or must be derivable from a non-empty line of 'content').",
        titleNotSlugifiable: "Title has no alphanumeric character.",
        tagReserved:
          'Tags starting with "external:" are reserved for the server (traceability of writes through an external key) and cannot be provided by the client.',
        saveFailed: "Failed to save the memory.",
        writeFailed: "Internal error while writing the memory.",
        summaryProtected:
          "Deletion refused: this is a compaction checkpoint (type 'summary'), managed automatically by the compaction-checkpoint extension.",
        deleteFailed: "Failed to delete the memory.",
        namespaceUnsupported:
          'Namespace is not implemented. Only "public" (alias of the global store) is available in v1.',
        routeUnknown: "Unknown route. See docs/shared-memory-api.md.",
      },
      agent: {
        notConfigured: "Agent API not configured. Create an API key in Settings → API Keys.",
        headerMissing: "Missing or invalid Authorization header. Use: Bearer <token>",
        tokenInvalid: "Invalid agent token",
      },
      settings: {
        alreadyUpToDate: "already up to date",
        invalidTargetVersion: "invalid target version",
        updateAckRequired: "breaking_changes_ack_required",
        dockerhubUsernameRequired: "dockerhub_username_required",
        dockerhubTokenRequired: "dockerhub_token_required",
        dockerhubLoginFailed: "dockerhub_login_failed",
        originsInvalid: "invalid_origin_list",
        originsTooMany: "too_many_origins",
        isolationInvalid: "invalid_isolation_setting",
        isolationUnavailable: "isolation_unavailable",
        buildfarmInvalid: "invalid buildfarm setting",
        buildfarmProjectUnknown: "unknown project id",
        buildfarmTooManySteps: "too many buildfarm commands",
        buildfarmCommandInvalid: "invalid buildfarm command",
        buildfarmDossierInvalid: "invalid buildfarm step folder",
        buildfarmExclusionsInvalid: "invalid buildfarm exclusions",
        buildfarmTimeoutInvalid: "invalid buildfarm timeout",
        buildfarmStepTimeoutInvalid: "invalid buildfarm step timeout",
        providerModelRequired: "provider and modelId required",
        projectIdRequired: "projectId required",
        thinkingLevelRequired: "level is required",
        concurrencyMaxSlotsInvalid: "maxLLMSlots must be an integer between 1 and 100000",
        concurrencyProviderMapInvalid: "providerMaxLLMSlots must be an object",
        concurrencyProviderKeyInvalid: "providerMaxLLMSlots: invalid provider key",
        concurrencyProviderSlotsInvalid:
          "providerMaxLLMSlots override must be an integer between 1 and 100000",
        concurrencyQueueTimeoutInvalid:
          "queueTimeoutMs must be an integer between 5000 and 43200000",
        concurrencyStreamSilenceInvalid:
          "streamSilenceTimeoutMs must be 0 (unlimited) or an integer between 30000 and 86400000",
        concurrencyAgentTimeoutInvalid:
          "agentHardTimeoutMs must be an integer between 0 and 86400000",
        outputMarginInvalid:
          "The output margin must be an integer number of tokens (or empty for automatic)",
        outputMarginOutOfRange: "The output margin must be between 0 and 65536 tokens",
      },
      images: {
        urlRequired: "The ComfyUI server URL is not configured.",
        urlInvalid: "Invalid ComfyUI server URL (http/https only).",
        urlBlocked: "Blocked link-local address: use a local or private address.",
        urlUnresolvable: "The ComfyUI server host cannot be resolved.",
        timeoutInvalid: "Max delay must be an integer between 10 and 3600 seconds.",
        outputDirInvalid:
          "The images sub-folder must be a path relative to the project, without '..'.",
        testTimeout: "The ComfyUI server did not answer in time.",
        testUnreachable: "ComfyUI server unreachable: check the URL and that the server is running.",
        testHttpError: "The ComfyUI server answered with an HTTP error.",
        testBadResponse: "The ComfyUI server returned an unreadable response (JSON expected).",
        projectInvalid: "Invalid project id.",
        projectNotFound: "Project not found.",
        workflowNotFound: "Workflow not found in this project.",
        injectPathInvalid: "Invalid image path (it must be relative to the project).",
        injectFileNotFound: "Image file not found in the project.",
        injectNotImage: "Only image files can be displayed in the chat thread.",
        workflowInvalid: "The graph is not a valid ComfyUI workflow in API format.",
        workflowFormatUnsupported:
          "This file is an INTERFACE workflow (nodes/links): in ComfyUI, use \"Save (API Format)\".",
        workflowLabelDuplicate:
          "The same label title is carried by several nodes: each label must designate exactly one node.",
        workflowLabelUnsupported:
          "A label sits on a node that does not carry the expected value (no writable field found).",
        workflowLabelsMissing:
          "Required labels are missing from the graph (PIWEB_PROMPT and PIWEB_OUTPUT).",
        workflowNameInvalid: "The workflow name is invalid (1 to 60 characters).",
        workflowNameDuplicate: "A workflow with this name already exists in this project.",
        workflowDescriptionInvalid: "The workflow description is required.",
        workflowDescriptionTooLong: "The workflow description exceeds 200 characters.",
        workflowInstructionsInvalid: "The instructions must be text.",
        workflowInstructionsTooLong:
          "The instructions exceed 8,000 characters (nothing is truncated: shorten them).",
        workflowRatioInvalid: "Invalid ratio (expected \"width:height\", for example 16:9).",
        workflowTooLarge: "The workflow graph exceeds 2 MB.",
        workflowLimitReached: "The maximum number of workflows (20) is reached for this project.",
        workflowsStorageCorrupt:
          "This project's workflows file is unreadable: it is not overwritten automatically.",
        workflowsStorageFailed: "Failed to save the project workflows.",
        // ── Client ComfyUI + générateur (lot 4 : images/comfy-client.ts, images/generator.ts) ──
        comfyNotConfigured: "No ComfyUI server is configured (Settings → Images).",
        comfyUrlInvalid: "Invalid ComfyUI server URL.",
        comfyUrlBlocked: "Blocked ComfyUI server address (link-local is not allowed).",
        comfyUnreachable: "ComfyUI server unreachable: check the URL, the port and that the server is running.",
        comfyHttpError: "The ComfyUI server answered with an HTTP error.",
        comfyPromptRejected: "The ComfyUI server rejected the workflow (invalid graph or node in error).",
        comfyTimeout: "The ComfyUI server did not answer in time.",
        comfyBadResponse: "The ComfyUI server returned an unusable response.",
        comfyNotImage: "The ComfyUI server returned something other than an image.",
        comfyImageTooLarge: "The generated image exceeds the maximum size: it is not kept.",
        comfyNoImage: "The workflow output node produced no image.",
        comfyExecutionFailed: "The workflow execution failed on the ComfyUI server.",
        comfyJobLost: "The job disappeared from the server queue without producing a result.",
        comfyGenerationTimeout: "The generation did not complete within the configured maximum delay.",
        comfyCancelled: "The image generation was cancelled.",
        promptRequired: "The prompt is required: describe the image to produce.",
        promptTooLong: "The prompt exceeds the maximum length (nothing is truncated: shorten it).",
        negativeTooLong: "The negative prompt exceeds the maximum length.",
        modelInvalid: "The model name is invalid.",
        sizeInvalid: "Dimensions must be integers between 64 and 4096 pixels.",
        ratioInvalid: "Invalid ratio: expected \"width:height\" (for example 16:9).",
        seedInvalid: "The seed must be a non-negative integer.",
        workflowLabelMissing: "The workflow has no required \"PIWEB_OUTPUT\" label: the output node is unknown.",
        workflowNodeMissing: "A labelled node of the workflow is missing from the graph.",
        projectRootInvalid: "The project folder cannot be found: the image cannot be saved.",
        imagePathEscape: "The output path would leave the project: write refused.",
        imageWriteFailed: "Could not save the image file into the project.",
      },
      gitCredentials: {
        invalid:
          "Invalid access token: it must be provided and must not exceed 4096 characters.",
        invalidHost:
          "Invalid host: use a bare hostname (for example gitlab.example.com), without scheme, path or port.",
        exists:
          "A token is already stored for this host. Confirm the replacement: the new token applies to EVERY repository of this host.",
        storeUnreadable:
          "The credentials file could not be written: the token was NOT saved. Move away (or restore) the \"data/credentials.enc\" file of the Pi-Web data directory, restart Pi-Web, then save the token again.",
        remoteHostUnknown:
          "Cannot determine the host of this repository: check the remote URL (for example https://gitlab.example.com/group/project.git). Nothing was saved.",
      },
      // ── CBM code graph (routes/cbm.ts, pi/cbm-reindex.ts) ──
      cbm: {
        projectIdRequired: "The project id (projectId) is required.",
        projectNotFound: "Project not found.",
        projectCwdMissing: "The project has no directory to index.",
        linkedNoSubprojects:
          "This linked project has no resolvable sub-project to index (check the linked project links).",
        reindexInProgress: "A CBM reindex is already running: try again in a moment.",
        binaryNotFound:
          "The codebase-memory-mcp binary could not be found: the CBM graph is unavailable.",
        reindexFailed: "CBM indexing failed.",
      },
    },
  },

  // ── Panels (floating window titles + header switcher) ──
  panels: {
    pi: "PI",
    terminal: "TERMINAL",
    files: "FILES",
    skills: "SKILLS",
    short: {
      pi: "PI",
      terminal: "TERM",
      files: "FILES",
      skills: "SKILLS",
    },
    // LONG panel labels (LayoutRenderer slot selector + Layout tab) —
    // formerly PANEL_LABELS in types.ts.
    labels: {
      pi: "PI (Chat)",
      terminal: "Terminal",
      files: "Files",
      skills: "Skills",
    },
  },
  newChatConfirm: {
    title: "NEW CONVERSATION",
    description: "This will start a new conversation and clear the current one.",
    warning: "The current messages will be permanently lost. This action cannot be undone.",
  },
  settings: {
    // Settings modal title (header).
    title: "SETTINGS",
    tabs: {
      models: "Model Library",
      analysis: "Analysis Models",
      extensions: "Extensions & Skills",
      general: "General",
      images: "Images",
      memory: "Memory",
      security: "Security",
      buildfarm: "Buildfarm",
      layout: "Layout",
      shortcuts: "Shortcuts",
      apiKeys: "API Keys",
    },
    // “Clear” button of the model selectors (Analysis Models tab).
    clear: "Clear",
    // ── MCP (read-only, Extensions tab) ──
    mcp: {
      readOnly: "read-only",
      none: "No MCP server configured",
      disabled: "disabled",
      directPrefix: "Tools reach the model only with",
    },
    // ── “Analysis Models” tab ──
    analysis: {
      visionModelAria: "Vision model",
      title: "Analysis Models",
      intro:
        "Configure models used for file analysis (PDFs, images, audio, etc.). If a model is not set, the main conversation model will be used (or raw extraction for text-based files).",
      visionModelTitle: "Vision Model",
      visionModelDesc:
        "Used for image analysis when the main model doesn't support vision",
      noneUseMainModel: "— None (use main model) —",
      noVisionModels:
        "No vision-capable models found. Add a model with vision support in Model Library.",
      visionModelsAvailable: (n: number) => `${n} vision model(s) available`,
      audioModelTitle: "Audio / Transcription Model",
      audioModelDesc: "Used for audio transcription (requires compatible service)",
      notConfigured: "— Not configured —",
      audioWhisperNote:
        "Audio transcription requires a Whisper-compatible service. Coming soon.",
      commitModelTitle: "Commit Message Model",
      commitModelDesc: "Used for generating AI commit messages",
      useDefaultModel: "— Use default model —",
      librarianModelTitle: "Librarian Model",
      librarianModelDesc:
        "Used for documentation synthesis in the librarian service",
      webclawTitle: "Webclaw Configuration",
      webclawDesc: "Web scraping & search service for the librarian",
      webclawUrlLabel: "URL",
      tavilyTitle: "Tavily API Key",
      tavilyDesc:
        "Web search API for the librarian (used when Webclaw search is unavailable)",
      // Save button of the Webclaw / Tavily blocks.
      save: "SAVE",
      apiKeyLabel: "API Key",
      // “Get a free key at tavily.com (1000 searches/month free)” line: the
      // domain is a link, hence two fragments around <a>.
      tavilyFreeKeyPrefix: "Get a free key at",
      tavilyFreeKeySuffix: "(1000 searches/month free)",
      howItWorks: {
        title: "How file analysis works",
        pdfLabel: "PDFs & Text",
        pdfDesc: "— Extracted directly, no model needed",
        imagesLabel: "Images",
        imagesDesc:
          "— Sent to the main model if it supports vision, otherwise sent to the Vision Model above",
        audioLabel: "Audio",
        audioDesc: "— Requires a transcription service (not yet available)",
        videoLabel: "Video",
        videoDesc: "— Requires ffmpeg + transcription (not yet available)",
      },
    },
    // ── “Extensions & Skills” tab ──
    extensions: {
      reloadHint:
        "Extensions and skills are loaded when a Pi session starts. Changes require a session reload.",
      reloadSession: "Reload session",
      reloading: "Reloading…",
      reloaded: "✓ Reloaded",
      reloadError: "Failed to reload session",
      subTabs: {
        packages: "PACKAGES",
        resources: "RESOURCES",
      },
      packagePlaceholder: "npm package or git URL (e.g. @pi/extension-memory)",
      installing: "Installing...",
      add: "ADD",
      noPackages: "No packages installed yet.",
      remove: "Remove",
      unknownType: "unknown",
      scopeProject: "project",
      addError: "Failed to add package",
      configPrefix: "Config:",
      manualAddLabel: "Add a resource path manually:",
      manualType: {
        extension: "Extension",
        skill: "Skill",
        prompt: "Prompt",
        theme: "Theme",
      },
    },
    // ── Resource lists (Enable/Disable toggles) ──
    resources: {
      enable: "Enable",
      disable: "Disable",
      // Section headers per resource type (ResourceSection).
      labels: {
        extensions: "Extensions",
        skills: "Skills",
        prompts: "Prompts",
        themes: "Themes",
      },
      // “No <type> configured” message: French needs a gendered wording, hence
      // the internal table in fr.ts (EN = “No <type> configured”).
      none: (type: string) => `No ${type} configured`,
    },
    // ── “API Keys” tab ──
    apiKeys: {
      namePlaceholder: "Key name (e.g. My Agent)",
      deleteKey: "Delete key",
      // Intro sentence: the `Authorization: Bearer <token>` code fragment is
      // not translated, hence two pieces.
      introPrefix:
        "API keys allow external agents (OpenClaw, Hermes, custom scripts) to interact with Pi-Web. Use the token in the",
      introSuffix: "header.",
      create: "+ Create",
      none: "No API keys yet. Create one to enable the agent API.",
      reveal: "👁 Reveal",
      created: (date: string) => `Created: ${date}`,
      lastUsed: (date: string) => `Last used: ${date}`,
    },
    // ── Librarian API keys (section of the “API Keys” tab) ──
    librarianKeys: {
      namePlaceholder: "Agent name (e.g. openclaw)",
      revokeKey: "Revoke key",
      title: "Librarian API Keys",
      description:
        "API keys for external agents to access the librarian service (search, archive, library). Agents must send X-API-Key in ADDITION to their Bearer token on librarian routes.",
      newKeyCreated: "✓ New key created — copy it now (shown only once):",
      generate: "+ Generate",
      noKeys: "No librarian API keys yet.",
      created: (date: string) => `Created: ${date}`,
    },
    // ── “Shortcuts” tab ──
    shortcuts: {
      browserConflict: "Conflicts with a browser shortcut",
      intro:
        "List of keyboard shortcuts available in Pi-Web. Some shortcuts may conflict with the browser (see ⚠).",
      categories: {
        application: "Application",
        chat: "Chat",
        modals: "Modals",
      },
      desc: {
        openSettings: "Open Settings",
        toggleDebug: "Toggle debug overlay",
        closeModalViewer: "Close modal / viewer / abort",
        toggleDisplayDetail:
          "Expand/collapse display details (thinking blocks, tool outputs, sub-agents)",
        cycleThinking: "Cycle thinking level (off→high)",
        sendMessage: "Send the message",
        newLine: "New line in the message",
        confirmSave: "Confirm / save",
        closeModal: "Close the modal",
      },
      footer:
        "💡 Shortcuts are hard-coded. A future version will let you customize them (see ROADMAP.md → \"Shortcuts tab in Settings\").",
    },
    // ── “Layout” tab ──
    layout: {
      defaultSlotOrder: "DEFAULT SLOT ORDER",
      intro:
        "Configure the layout for 2 and 3 active panels (4+ falls back to equal panes). Switch panels ON/OFF via the header buttons. Use the dropdown in each panel's header to swap modules.",
      panels2: "2 PANELS",
      panels3: "3 PANELS",
      slotOrderHint:
        "Order determines which panel goes in which position. Swap at runtime via dropdowns.",
      resizeHint:
        "Drag dividers between panels to resize. Sizes are saved per layout type.",
      // Layout labels (key = layout type).
      layouts: {
        horizontal2: "◫ Side by side",
        vertical2: "⬜ Stacked",
        horizontal3: "◫◫◫ 3 columns",
        vertical3: "3 rows",
        top2Bottom1: "2 top / 1 bottom",
        top1Bottom2: "1 top / 2 bottom",
        left2Right1: "2 left / 1 right",
        left1Right2: "1 left / 2 right",
      },
    },
    general: {
      title: "General",
      saveError: "Failed to save settings",
      // ── HTTP Basic authentication of the web interface ──
      auth: {
        title: "WEB INTERFACE AUTHENTICATION",
        description:
          "Set credentials to protect the web interface with HTTP Basic Authentication. Leave empty to disable authentication.",
        username: "Username",
        password: "Password",
        usernamePlaceholder: "admin",
        // Password mask (identical in both languages).
        passwordPlaceholder: "••••••••",
        save: "SAVE CREDENTIALS",
      },
      language: "Language",
      systemDefault: "System default",
      // ── Renamed setting (LOT 1): ex-thinkExpand → displayDetail — controls
      // the collapse of ALL detail blocks (thinking, tool outputs, sub-agents).
      // Failures always stay expanded regardless of the value.
      displayDetail: "Expand display details by default",
      displayDetailDesc: "Automatically expand detail blocks (thinking, tool outputs, sub-agents). Failures always stay expanded.",
      concurrency: {
        title: "CONCURRENCY",
        description: "Limits the number of simultaneous LLM calls and agent sessions. Pending calls are queued.",
        llmSlots: "☎️ LLM slots max (global default)",
        queueTimeout: "⏳ Queue wait timeout (seconds)",
        queueTimeoutHint: "Max time a call waits in the queue before being abandoned (5 s to 12 h / 43200 s). Default: 3600 s (1 h).",
        durationsTitle: "⏱ DURATIONS & LIMITS",
        silenceTimeout: "Stream silence timeout (minutes)",
        silenceTimeoutHint: "A run is stopped only after this long with NO streamed event. Any event resets the counter → a generation of several hours is never cut. 0 = unlimited. Default: 15 min.",
        hardTimeout: "Last-resort guard (minutes)",
        hardTimeoutHint: "Optional total-duration cap. Keep at 0 (disabled) to never cut a long work by duration. Default: 0.",
        save: "SAVE",
        perProviderMoved: "The number of concurrent calls per provider is now set in each provider's settings (Model library → Providers). Default: 3.",
        usageByProvider: "Per-provider usage",
        usageEmpty: "No LLM activity.",
        usageRow: (provider: string, used: number, max: number, queue: number) =>
          `${provider} · ${used}/${max} in use${queue > 0 ? ` · ${queue} queued` : ""}`,
        statsLlm: (used: number, max: number, queue: number) =>
          `☎️ LLM (global default): ${used}/${max} in use${queue > 0 ? ` · ${queue} queued` : ""}`,
        saveError: "Failed to save concurrency settings",
      },
      // ── OUTPUT CAP: "output ≤ contextWindow − input", recomputed per request
      // (see backend/src/pi/output-cap.ts).
      outputCap: {
        title: "OUTPUT CAP",
        description: "Bounds a model's output token budget to what is left of its context window (window − input − margin), recomputed on every request.",
        margin: "Safety margin (tokens)",
        marginAuto: "Automatic",
        marginHint: "Margin taken off the window before bounding the output. Empty = automatic: 1% of the window, clamped between 1024 and 4096 (128 k → 1311 · 256 k → 2622 · 1 M → 4096).",
        save: "SAVE",
        saveError: "Failed to save the output margin",
      },
      // ── Libry (Lot B): Pi-Web is a CLIENT of the Libry librarian service.
      // Service URL + API key (key is never echoed back) and the
      // `librarian.backend` switch: "local" = Pi-Web built-in librarian (default),
      // "libry" = Libry service. Switch is read hot, reversible.
      libry: {
        title: "LIBRY — LIBRARIAN SERVICE",
        description: "Libry is the librarian service (documents, web search, screenshots). Pi-Web is its client: librarian searches and archives go through this service.",
        backendLabel: "Librarian backend",
        backendLocal: "Pi-Web (local)",
        backendLibry: "Libry service",
        activeBackend: (backend: string) => `Active backend: ${backend}`,
        backendHint: 'On "Libry service", the librarian_search and librarian_archive tools and the automatic upkeep go through the Libry service. Reversible at any time: switching back to "Pi-Web (local)" is enough.',
        urlLabel: "Service URL",
        // URL example (identical in both languages).
        urlPlaceholder: "http://libry:3007",
        apiKeyLabel: "API Key",
        apiKeyHint: "Leave empty to keep the current key.",
        envManaged: "Managed by environment",
        save: "SAVE",
        saveError: "Failed to save the Libry settings",
      },
      additional: "Additional parameters will be added here as needed.",
    },
    // ── Images tab: image generation through a ComfyUI server ──
    images: {
      title: "IMAGE GENERATION (COMFYUI)",
      description:
        "ComfyUI server used to generate images. Produced images are saved inside the project (output folder below).",
      urlLabel: "ComfyUI server URL",
      // URL example (identical in both languages).
      urlPlaceholder: "http://127.0.0.1:8188",
      apiKeyLabel: "API key (optional)",
      apiKeyHint: "Leave empty to keep the current key.",
      timeoutLabel: "Max delay (seconds)",
      timeoutHint: "Maximum duration of a generation, in seconds (10 to 3600).",
      outputDirLabel: "Images sub-folder",
      outputDirHint: "Project folder where images are written (default assets/images).",
      envManaged: "Managed by environment",
      save: "SAVE",
      saveError: "Failed to save the image settings",
      test: "TEST CONNECTION",
      testing: "TESTING…",
      testSuccess: (version: string, seconds: string) =>
        version
          ? `✓ Connected to ComfyUI ${version} (${seconds}s)`
          : `✓ Connected to ComfyUI (${seconds}s)`,
      testFailure: (message: string) => `✗ Test failed: ${message}`,
      testDefaultError: "Could not reach the ComfyUI server",
      // ── ComfyUI workflows, per project ──
      workflows: {
        title: "PROJECT WORKFLOWS",
        description:
          "ComfyUI workflows specific to each project (a logo, a game character…). They live on the server, outside the repository.",
        noProject: "No active project: select a project to manage its workflows.",
        empty: "No workflow saved for this project.",
        count: (count: string, max: string) => `${count} / ${max} workflows`,
        add: "ADD A WORKFLOW",
        addTitle: "NEW WORKFLOW",
        editTitle: (name: string) => `EDIT "${name}"`,
        edit: "Edit",
        remove: "Delete",
        setDefault: "Set as default",
        defaultBadge: "default",
        nodes: (count: string) => `${count} node(s)`,
        nameLabel: "Workflow name",
        namePlaceholder: "logo, character, photo…",
        descriptionLabel: "Short description (used for picking)",
        descriptionPlaceholder: "Logo — flat vector mark on a plain background",
        instructionsLabel: "Instructions for the model (read on demand)",
        instructionsPlaceholder: "How to write the scene so this workflow renders what you want…",
        ratioLabel: "Ratio (optional)",
        // Ratio example (identical in both languages).
        ratioPlaceholder: "16:9",
        defaultLabel: "Default workflow for the project",
        graphLabel: "ComfyUI graph (JSON, API format)",
        graphPlaceholder: "Paste the \"Save (API Format)\" JSON from ComfyUI here…",
        graphEditHint: "Leave empty to keep the current graph.",
        labelsTitle: "Labels",
        labelsRequiredHint: "Required: PIWEB_PROMPT and PIWEB_OUTPUT.",
        labelRequired: (label: string) => `${label} (required)`,
        create: "ADD",
        save: "SAVE",
        saving: "SAVING…",
        cancel: "CANCEL",
        saved: "Workflow saved",
        deleted: "Workflow deleted",
        deleteConfirm: (name: string) => `Delete workflow "${name}"?`,
        loadError: "Could not load the project workflows",
        saveError: "Failed to save the workflow",
        deleteError: "Failed to delete the workflow",
        missingLabels: (labels: string) => `Missing labels: ${labels}`,
      },
      // ── Try a workflow (HolafImagegen brick panel) ──
      try: {
        title: "TRY A WORKFLOW",
        description:
          "Prepare an image request: pick a project workflow, describe the scene, pick a format.",
        hint:
          "Generation runs in the chat: the agent calls the image generation tool and the image is saved inside the project. The prepared request is copied: paste it in the chat.",
        noProject: "No active project: select a project to prepare a request.",
        noWorkflows: "No workflow in this project: add one above (the style stays optional).",
        loadError: "Could not load the project workflows",
        scene: "Image scene",
        scenePlaceholder: "A red fox in the snow, soft morning light…",
        workflow: "Style (workflow)",
        format: "Format",
        formatSquare: "Square (1024 × 1024)",
        formatLandscape: "Landscape (1536 × 1024)",
        formatPortrait: "Portrait (1024 × 1536)",
        prepare: "PREPARE THE REQUEST",
        cancel: "CANCEL",
        running: "Preparing…",
        ready: "Ready",
        open: "Open",
        error: "Could not prepare the request",
        imageAlt: "Generated image",
        copied: "Request copied: paste it in the chat.",
        copyFailed: "Request ready below: copy it into the chat.",
        requestLabel: "Request to paste in the chat",
        request: (scene: string, workflow: string, format: string) =>
          workflow
            ? `Generate an image: ${scene} (style "${workflow}", format ${format}).`
            : `Generate an image: ${scene} (format ${format}).`,
      },
    },
    security: {
      origins: {
        title: "ALLOWED ORIGINS",
        description: "Origins allowed to access the API and the WebSocket (in addition to agent tokens and local connections). Leave empty to only use environment variables. Changes take effect immediately, no restart required.",
        add: "Add origin",
        remove: "Remove",
        // URL example (identical in both languages).
        placeholder: "https://pi.example.com",
        save: "SAVE",
        saving: "SAVING…",
        saved: "✓ SAVED",
        loading: "Loading…",
        loadError: "Failed to load allowed origins",
        saveError: "Failed to save",
        invalidOrigin: (o: string) => `Invalid origin: ${o}`,
        effectiveValue: "Effective value",
        source: "Source",
        sourceEnv: "Environment variables (ALLOWED_ORIGINS / WS_ALLOWED_ORIGINS)",
        sourceUi: "UI configuration (this page)",
        sourceEnvUi: "Environment + UI configuration (union)",
        sourceDefault: "No configuration — all origins are allowed (*)",
        wildcardHint: "\"*\" allows every origin (discouraged without a reverse proxy).",
      },
      isolation: {
        title: "LLM DISK ISOLATION",
        description: "Prevents an agent working on one project from reading or modifying the files of the OTHER projects installed on the same machine.",
        label: "Isolate disk access (a project only sees its own folder)",
        help: "What it does: the agent terminal and its file read/write tools only see the project folder (and its linked sub-projects). What it does NOT do: the manual Pi-Web terminal stays outside the isolation, and network access remains open.",
        loading: "Loading…",
        loadError: "Failed to load the isolation status",
        saveError: "Failed to save the isolation setting",
        availableHint: "Isolation available: enabling it takes effect immediately, no restart required.",
        unavailable: "Unavailable: the \"bubblewrap\" sandbox is not installed in the image — isolation cannot be enabled right now.",
        reason: "Technical detail",
      },
    },
    // ── Buildfarm: background autotest (global + per-project setting) ──
    buildfarm: {
      title: "BUILDFARM — BACKGROUND AUTOTEST",
      description:
        "At the end of a turn, Pi-Web runs the project's tests in a throwaway copy (sandbox) and delivers the verdict in the thread, without spending any token. This screen configures what runs: to launch an autotest, ask the orchestrator.",
      loading: "Loading…",
      loadError: "Failed to load the buildfarm setting",
      saveError: "Failed to save the buildfarm setting",
      globalToggle: "Enable the buildfarm (global setting, applies to every project)",
      globalOffHint: "Buildfarm disabled globally: no autotest will run, even for a project enabled below.",
      noProjects: "No project registered.",
      projectInactiveGlobal: "inactive (global buildfarm disabled)",
      projectEnabled: "Autotest enabled for this project",
      linkedBadge: "linked workspace",
      linkedHint:
        "Linked project: by default the autotest covers the WHOLE workspace (every sub-project) and can be long. Restrict it with the commands below (for example the backend and frontend of a single sub-project).",
      detectionTitle: "AUTOMATIC DETECTION",
      detectionNone: "Nothing detected automatically in this folder (no recognised test).",
      detectionError: "Detection failed",
      detectionHint: "Without a command configured below, the detected commands are the ones executed.",
      commandsTitle: "EXECUTED COMMANDS (replace detection)",
      commandsNone: "No command configured: automatic detection applies.",
      commandNamePlaceholder: "Label",
      commandPlaceholder: "command (e.g. npx vitest run)",
      commandFolderPlaceholder: "sub-folder (root if empty)",
      addCommand: "Add a command",
      removeCommand: "Remove the command",
      moveUp: "Move up",
      moveDown: "Move down",
      useDetection: "Use detected commands",
      resetProject: "Reset this project",
      maxStepsHint: (n: string) => `Maximum ${n} commands per autotest.`,
      exclusionsTitle: "SNAPSHOT EXCLUSIONS (TAR)",
      exclusionsHint: "Separated by spaces or commas. Defaults:",
      exclusionsCustomWarning:
        "This project has its own exclusion list: it REPLACES the default list (no merge) — remember to put .gradle build local.properties back if the project is Gradle/Android.",
      exclusionsPlaceholder: "node_modules .git dist .data *.tsbuildinfo .gradle build local.properties",
      previewTitle: "PREVIEW — STEPS OF THE NEXT AUTOTEST",
      previewEmpty: "No step: the buildfarm will run nothing for this project.",
      timeoutsTitle: "TIMEOUTS",
      timeoutLabel: "Maximum autotest duration (minutes)",
      timeoutHint: (min: string, max: string, def: string) =>
        `Past it, the job is stopped and the report says which steps were planned and where it stopped. Between ${min} and ${max} minutes (default ${def} min).`,
      stepTimeoutLabel: "Maximum duration per step (minutes)",
      stepTimeoutHint: (min: string, max: string, def: string) =>
        `A step that runs too long is marked “timeout” and the following steps still run. Between ${min} and ${max} minutes (default ${def} min).`,
      timeoutSecondsEquivalent: (s: string) => `that is ${s} s`,
      timeoutInvalid: "Invalid timeout: give a whole number of minutes within the stated bounds.",
      timeoutEnvOverride:
        "The server enforces the maximum duration through the PIWEB_BUILDFARM_TIMEOUT_MS variable: the value saved here is kept, but the variable wins.",
      projectTimeoutsTitle: "TIMEOUTS OF THIS PROJECT (they replace the global ones)",
      projectTimeoutLabel: "Maximum autotest duration (minutes)",
      projectStepTimeoutLabel: "Maximum duration per step (minutes)",
      projectTimeoutPlaceholder: "global",
      projectTimeoutHint: (globalMin: string) =>
        `Empty field ⇒ the global timeout applies (${globalMin} min). Otherwise this project's value replaces the global one.`,
      projectTimeoutInvalid:
        "Invalid project timeout: leave the field empty (global timeout) or give a whole number of minutes within the bounds.",
      save: "Save",
      saving: "Saving…",
      saved: "Saved",
      saveHint: "Applied immediately, no restart needed. An already running autotest is left untouched.",
    },
    dockerhub: {
      title: "Docker Hub",
      username: "Username",
      usernamePlaceholder: "username",
      token: "Access Token",
      // Token prefix (identical in both languages).
      tokenPlaceholder: "dckr_pat_••••••••",
      tokenHint: "Authenticates docker pull / compose pull run inside the container — avoids the « toomanyrequests » error (anonymous pull rate limit). Create an Access Token at:",
      connect: "CONNECT",
      connectedAs: (u: string) => `✓ Connected as ${u}`,
      notConfigured: "Not configured — pulls are limited to the anonymous quota",
      saved: "✓ CONNECTED",
      error: "Docker Hub connection failed",
    },
  },
  statusBar: {
    noProject: "No project",
    ctx: (n: string) => `ctx ${n}K`,
    contextTooltip: (ctx: string, total: string) => `Context: ${ctx} tokens\nTotal: ${total} tokens`,
    contextWindow: "Model context window",
    // After compaction the SDK no longer knows the context size: say it
    // explicitly instead of showing the stale value.
    ctxCompacted: "ctx — compacted",
    contextCompactedTooltip: (total: string) =>
      `Context compacted — the exact token count will be known on the next message (no estimate shown).\nTotal: ${total} tokens`,
    contextPercentUnknown: "—",
    // Session model NOT resolved (missing, sentinel "unknown" provider, or
    // removed from the library): explicit state + action (the label is a button
    // opening the model selector).
    modelMissing: "Model not found — pick a model",
    modelMissingTooltip:
      "No usable model is applied to this session (missing, unknown provider, or removed from the library) — click to pick a model",
  },
  usage: {
    title: "Usage Statistics",
    today: "Today",
    thisWeek: "This week",
    thisMonth: "This month",
    all: "All time",
    totalTokens: "Total tokens",
    inputTokens: "Input tokens",
    outputTokens: "Output tokens",
    hour: "Hour",
    day: "Day",
    model: "Model",
    period: "Period",
    hourDisabled: "Only available for Today",
    totalInput: "Total input",
    totalOutput: "Total output",
    group: "Group by",
    chartType: "Type",
    chartBar: "Bars",
    chartLine: "Line",
    chartPie: "Pie",
    loadError: "Error loading data",
    noDataForPeriod: "No data for this period",
    totalLabel: "Total:",
    input: "Input",
    output: "Output",
  },
  viewer: {
    close: "Close",
    attachment: "Attachment",
    image: "Image",
    fit: "Fit",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
  },
  // ── Preview window (floating) ──
  preview: {
    refresh: "Refresh",
    mobile: "Mobile view (375px)",
    desktop: "Desktop view (100%)",
    maximize: "Fullscreen",
    restore: "Exit fullscreen",
    popupMode: "Popup mode: upcoming previews will open in a separate window",
    openNewTab: "Open in new tab",
    close: "Close",
    mockup: "Mockup",
  },
  // ── Interface settings (opening preferences) ──
  ui: {
    previewMode: {
      title: "IMAGES AND PREVIEWS",
      desc: "Open images and web previews in a browser popup window instead of the internal windows.",
      internal: "Internal modal",
      popup: "Popup",
      internalHint: "Previews and images open in windows built into Pi-Web.",
      popupHint: "Previews in a single reused popup; each image in its own popup.",
    },
  },
  common: {
    cancel: "Cancel",
    download: "Download",
    loading: "Loading...",
    saved: "Saved",
    // Copy buttons of the API keys (API Keys tab).
    copied: "✓ Copied",
    copy: "📋 Copy",
    // Fallback when the server returns an error without a message.
    requestFailed: "Failed",
    confirm: "Confirm",
    none: "None",
    on: "ON",
    off: "OFF",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    dialog: "Dialog",
    close: "Close",
    // Floating window: dock the window back into the interface.
    dock: "Dock",
    openInNewWindow: "Open in new window",
    detach: "Detach",
  },

  // ── Theme picker (ThemePicker) ──
  // Matrix = Pi-Web identity theme (historical neon green), DEFAULT.
  themes: {
    title: "THEME",
    trigger: "Choose theme",
    mode: "Dark or light mode",
    dark: "Dark",
    light: "Light",
    defaultBadge: "DEFAULT",
    scanlines: "Scanlines",
    migrationNote: "Migration: a previously chosen theme or accent is carried over into the matching holaf library family (green → Matrix).",
    names: {
      matrix: "Matrix",
      corail: "Coral",
      ambre: "Amber",
      emeraude: "Emerald",
      turquoise: "Turquoise",
      amethyste: "Amethyst",
      neutre: "Neutral",
    },
  },
  // ── Current activity (composer status line + StatusBar) ──
  activity: {
    inProgress: "In progress…",
    thinking: "Thinking…",
    tool: "Running a tool…",
    generating: "Generating response…",
    // Delegated work (tool `delegate`): the main session stays silent for the
    // whole sub-agent run — this label is the honest source.
    delegating: "Delegation in progress…",
    // Silence of the MAIN run beyond the watchdog threshold (App.tsx, 60s).
    stalled: "no activity for 60s",
    stalledTooltip: "No event from the main run for 60s — click ABORT to interrupt if needed.",
    routingPrefix: "Routing: ",
    planning: "Planning",
    execute: "Executing",
    review: "Reviewing",
    integrate: "Integrating",
    tooltip: "The agent is processing your request",
  },
  // ── Routing configuration (RoutingConfigModal) ──
  routingModal: {
    // The "routing enabled" setting has NO control here anymore: it is written
    // by the ROUTING switch in the top bar (single source of truth). Two
    // controls for one state could contradict each other, so this indication is
    // READ ONLY.
    enabledReadOnlyTitle: "Routing set from the top bar",
    enabledReadOnlyOn: "ON",
    enabledReadOnlyOff: "OFF",
    enabledReadOnlyHint:
      "Only one control for this state: the ROUTING switch in the top bar. It cannot be changed here — two controls could contradict each other and the switch must always describe what really routes.",
    enabledReadOnlyEffectiveOff:
      "Routing only applies in harness mode: while the switch is off nothing is routed (the settings below are kept).",
    thinkingLabel: "Thinking level",
    thinkingDefaultOption: "— Default (mode thinking) —",
    summaryModelDefault: "default model",
    // Explicit fallback of a category without a model: the project default
    // model (`projectModes[<id>].code.modelId`, the selector one), named.
    emptyCategoryFallback: (model: string) => `Empty → default model: ${model}`,
    emptyCategoryFallbackActive: (model: string) => `Empty → default model: ${model} (applied)`,
    emptyCategoryNoDefault:
      "No default model defined — this category cannot work",
    summaryWithThinking: (model: string, thinking: string) => `${model} · ${thinking} thinking`,
    summaryDefaultThinking: (model: string) => `${model} · mode thinking`,
    saved: "Routing saved",
    saveError: "Failed to save routing",
    thinkingLevels: {
      off: "off",
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "very high",
      max: "max",
    },
    // ── Optional triage classifier (chat or System One) ──
    // The System One explanation paragraph holds markup (<strong>,
    // <code>clef</code>): it is split into fragments assembled by the
    // component around the tags — same split as in FR.
    classifier: {
      typeAria: "Triage classifier type",
      optionChat: "Chat — the model answers with a triage JSON",
      optionSystemOne: "System One — native decision (choice + probability)",
      noneLabel: "— None (heuristic triage) —",
      systemOneModelLabel: "Decision model (System One)",
      systemOneHint1: "The",
      systemOneHint2: "decision",
      systemOneHint3: "model (e.g.",
      systemOneHint4:
        "clef on Ollama Cloud, direct or via Switchy). It writes no text: it returns a category, a risk probability and a confidence in a single pass. Leave “none” to keep the heuristic triage.",
      systemOneThreshold: "Confidence threshold (System One)",
      systemOneThresholdHint:
        "Lower = more decisions made by the model. A 4-option choice naturally has a low confidence; the risk threshold protects independently.",
      chatModelLabel: "Chat classifier model",
      // Type selector label (prefixed by 🔎 in the component).
      typeLabel: "Optional triage classifier",
      // System One model field header (prefixed by 🧩).
      systemOneModelTitle: "Decision model (System One)",
      // Help text under the chat classifier model selector.
      chatHint:
        "Optional cheap model for triage. Leave “none” to use the heuristic signal-based triage (always used as a fallback if the classifier fails).",
    },
    // ── Thresholds (sliders) of the routing modal ──
    thresholds: {
      reviewRiskTitle: "Review risk threshold",
      reviewRiskHint: "Above this risk score, the task is forced into review.",
      minConfidenceTitle: "Minimum confidence",
      minConfidenceHint:
        "Minimum confidence to accept a triage decision (otherwise standard fallback).",
      // Slider bounds (0 % / 100 % values).
      never: "0% (never)",
      always: "100% (always)",
      permissive: "0% (permissive)",
      strict: "100% (strict)",
    },
    // ── “Apply this routing to other projects” ──
    // Broad action that OVERWRITES configurations: explicit label, chosen
    // scope, numbered preview and mandatory confirmation.
    apply: {
      open: "🌐 Apply to other project(s)…",
      title: "APPLY THIS ROUTING TO OTHER PROJECTS",
      intro:
        "Routing is stored per project. This action copies the settings above and OVERWRITES the routing of the selected projects. Only routing is copied: each project's mode, mode model and agents are left untouched.",
      scopeLabel: "Apply to",
      scopeAll: "All projects",
      scopeAllExceptCurrent: "All projects except the current one",
      scopeLinked: "The current project and its linked sub-projects",
      scopeSelected: "Only the projects checked below",
      previewLoading: "Computing affected projects…",
      // Marker of the source project (the one whose routing is copied).
      currentBadge: "current",
      targetsTitle: (n: number) => `${n} project(s) will receive these settings:`,
      unchangedCount: (n: number) => `${n} project(s) will remain unchanged.`,
      skippedLine: (name: string) => `${name} — unchanged`,
      noTargets: "No project would be changed with this scope.",
      notLinked: "The current project is not a linked project: it has no sub-projects.",
      warningsTitle: "Models not found in the library",
      warningLine: (model: string, field: string) =>
        `“${model}” (${field}) → falls back to the default model, the configuration is not broken`,
      confirmLabel: (n: number) => `I understand the routing of ${n} project(s) will be overwritten`,
      applyButton: (n: number) => `Overwrite ${n} project(s)`,
      applying: "Applying…",
      cancel: "Cancel",
      close: "Close",
      error: "Failed to apply routing",
      success: (n: number) => `${n} project(s) updated`,
      fields: {
        trivial: "Trivial",
        standard: "Standard",
        complex: "Complex",
        review: "Review",
        classifierModelId: "chat classifier",
        systemOneModelId: "System One model",
      },
    },
  },
  // ── Sidebar ──
  sidebar: {
    deleteProject: "Delete project",
    projects: "PROJECTS",
    commands: "COMMANDS",
    commandTips: {
      newSession: "New session",
      compactContext: "Compact context",
      clearScreen: "Clear screen",
      reviewMode: "Toggle REVIEW mode",
      returnToHome: "Return to home",
      showHelp: "Show help",
    },
    // ── Current-project block + selection dropdown (replaces the full list) ──
    switchProject: "Switch project",
    searchProject: "Search a project…",
    noProjects: "No projects",
    // ── Past conversations (LOT E1 — read-only browsing) ──
    pastConversations: "Conversations",
    pastConversationsHint: "Browse this project's past conversations (read-only)",
    searchConversation: "Search a conversation…",
    refreshConversations: "Refresh list",
    loadingConversations: "Loading…",
    noConversations: "No past conversations",
    noConversationMatch: "No match",
    untitledConversation: "Untitled conversation",
    messageCount: (n: number) => `${n} message${n > 1 ? "s" : ""}`,
    // Context menu of the linked placeholder (storage "linked" project).
    linkedMenu: {
      menuHint: "Linked project — click to manage sub-projects",
      linkProject: "Link a project…",
      // Rename the linked project (inline input in the same menu).
      rename: "Rename",
      renameTitle: (name: string) => `Rename "${name}"`,
      renameLabel: "Project name",
      renamePlaceholder: "Project name",
      renameSave: "Save",
      renameEmpty: "Name cannot be empty",
      renameTooLong: (max: number) => `Name must be at most ${max} characters`,
      renameDuplicate: "Another project already uses this name",
      renameError: (m: string) => `Failed to rename: ${m}`,
      pickTitle: (name: string) => `Link a project to "${name}"`,
      pickBack: "Back",
      unlinkSection: "Unlink",
      linkError: (m: string) => `Failed to link: ${m}`,
      unlinkError: (m: string) => `Failed to unlink: ${m}`,
      // Multi-appartenance autorisée : on signale un projet déjà regroupé
      // ailleurs au lieu de le masquer silencieusement de la liste.
      linkedElsewhereBadge: (n: number) => `linked ×${n}`,
      linkedElsewhereHint: (name: string, n: number) =>
        `"${name}" is already grouped in ${n} other linked project(s). Adding it here will create a multiple membership.`,
      // Candidate-list checkbox (checked by default): hides projects already
      // members of ANOTHER linked group — unchecked, they reappear with the
      // "linked ×N" badge. The label describes the CHECKED-state effect.
      hideAlreadyLinked: "Hide projects already in a linked group",
      hiddenCount: (n: number) => `${n} hidden`,
      allHidden:
        "No eligible project outside linked groups — uncheck the box to show already-linked projects.",
      noMatch: "No match",
    },
    streaming: "Streaming",
    streamingStalled: "Streaming stalled",
    sessionActive: "Session active",
    // updateBadge: pi-agent version badge fallback (cbm button: see updateNow).
    updateBadge: "new!",
    // Hot update of the pi-agent SDK (UpdateAgentModal).
    updateConfirmTitle: "Update pi-agent?",
    updateConfirmBody: (latest: string, current: string) =>
      `Version ${latest} available (installed: ${current}). ⚠️ A prior audit is recommended: check the changelog, breaking changes and new tools before upgrading. The update installs the latest version, persists the pin and restarts Pi-Web.`,
    updateAuditFirst: "Audit first (recommended)",
    updateNow: "Update now",
    updatingTo: (v: string) => `Updating to ${v}... restarting`,
    updateSuccess: (v: string) => `Update to ${v} successful — restarting, auto-reconnecting.`,
    updateFailed: "Update failed",
    updateBreakingTitle: "Known breaking changes in this version jump",
    updateBreakingAck: "I acknowledge these known breaking changes and still want to update.",
  },

  // ── Past conversation (LOT E1 — read-only) ──
  pastConversation: {
    title: "PAST CONVERSATION",
    bannerTitle: "Browsing — read-only",
    bannerBody: "Past conversation: the current chat is unchanged. No message can be sent here.",
    back: "Back to current chat",
    loading: "Loading conversation…",
    loadError: "Failed to load the conversation",
    retry: "Retry",
    empty: "This conversation has no displayable messages.",
  },

  // ── Design ──
  design: {
    namePrompt: "Design name:",
    title: "DESIGN PROJECTS",
    loading: "Loading...",
    retry: "Retry",
    empty: "No designs yet.",
    new: "+ New design",
    import: "📥 Import from project",
    importFailed: "Import failed",
    createFailed: "Failed to create design",
    loadListFailed: "Failed to load designs",
    loadFailed: "Failed to load design",
    saveFailed: "Failed to save",
    // Design editor toolbar
    toolbar: {
      back: "← Back",
      backTitle: "Back to design list",
      undo: "Undo",
      redo: "Redo",
      save: "Save",
      preview: "Preview",
      sendToChat: "Send design to chat",
      export: "Export",
      exportTitle: "Export HTML/CSS",
    },
    // HTML/CSS export modal
    exportModal: {
      title: "EXPORT DESIGN",
      copiedHtml: "HTML copied!",
      copiedCss: "CSS copied!",
      copyFailed: "Failed to copy",
      copyHtml: "Copy HTML",
      copyCss: "Copy CSS",
      downloadHtml: "Download .html",
      documentTitle: "Exported Design",
    },
  },

  // ── Welcome View ──
  welcome: {
    title: "PI-WEB",
    subtitle: "Web interface for the Pi Coding Agent",
    piWeb: "Pi-Web",
    piSdk: "Pi SDK",
    node: "Node",
    checkingUpdates: "Checking for updates...",
    updateAvailable: (v: string) => `Update available: v${v}`,
    upToDate: "Up to date",
    checkForUpdates: "Check for updates",
    failedToLoad: "Failed to load status",
    failedToLoadProjects: "Failed to load projects",
    extensions: "EXTENSIONS",
    projects: "PROJECTS",
    noProject: "No projects yet.",
    addFirstProject: "+ Add your first project",
    sessions: (n: number) => `${n} session${n !== 1 ? "s" : ""}`,
    projectsCount: (n: number) => `${n} project${n !== 1 ? "s" : ""}`,
    selectProject: "Select a project to start",
    addBtn: "ADD",
    issuesWarning: (n: number) => `${n} extension${n > 1 ? "s" : ""} not installed — Settings → Extensions & Skills → Reload session`,
    shortcutSettings: "Settings",
    shortcutAbort: "Abort",
  },

  // ── Model Quick Switch ──
  modelSwitch: {
    code: "Default model",
    harness: "ROUTING",
    // Tooltips of the capability pictograms (model list).
    visionTitle: "Vision",
    reasoningTitle: "Reasoning",
    contextWindowTitle: "Context window",
    // “Context too large” warning: the sentence holds a <strong>, hence three
    // fragments assembled by the component (same split as in FR).
    compactTooLarge1: "This model has a",
    compactTooLarge2: "smaller context window",
    compactTooLarge3: "than your current conversation size.",
    // Compaction confirmation modal (“CONTEXT TOO LARGE”).
    compactTitle: "CONTEXT TOO LARGE",
    currentContext: "Current context:",
    newWindow: "New model's window:",
    compactAdvice:
      "You can compact the conversation first to fit within the smaller window, preserving key information.",
    compactAndSwitch: "COMPACT & SWITCH",
    // Error thrown when no project is active while saving the routing.
    noActiveProject: "No active project",
    // Empty state of the dropdown menu (model list).
    noModels: "No models configured",
    thinkingByModel: "Default thinking level for this model",
    thinkingDefault: "— Default —",
    // Single header control: ROUTING switch + model selector.
    routingOn: "ROUTING · active",
    routingOff: "ROUTING",
    routingEnable: "Enable routing — the 4 categories decide the model",
    routingDisable: "Disable routing — the model selector decides",
    routingSwitchAria: "Routing",
    // GLOBAL kill switch off on the server: the switch is then disabled (the
    // user cannot do anything about it, they must be told).
    routingBlockedGlobal:
      "Routing disabled globally by the server configuration (ROUTING_ENABLED=false) — the switch has no effect, nothing is routed.",
    routingToggleError: "Could not toggle routing — the switch shows the real state",
    routingBlockedShort: "disabled by the server",
    routingConfig: "Configure routing",
    selectorLockedByRouting:
      "Routing decides the model — disable ROUTING to pick one manually",
    selectorHint: "Default model: it decides (code mode) and is the fallback of an empty routing category",
    // SIGNALLED fallback: the mode's `modelId` points at a model that no longer
    // exists in the library ⇒ the selector falls back to another model.
    modeModelFallback: (model: string) => `Mode model not found — falling back to ${model}`,
    modeModelFallbackShort: "fallback",
    modelSwitchError: (detail: string) =>
      `Model switch refused${detail ? ` — ${detail}` : ""}`,
  },

  // ── Model Library ──
  modelLibrary: {
    providers: "PROVIDERS",
    models: "MODELS",
    connected: "✓ CONNECTED",
    error: "✗ ERROR",
    untested: "? UNTESTED",
    type: "TYPE",
    name: "NAME",
    cancel: "CANCEL",
    available: "AVAILABLE",
    selected: "SELECTED",
    update: "UPDATE",
    noMatches: "No matches",
    allAdded: "All models already added",
    manualAdd: "Manual add",
    manualAddPlaceholder: "Exact model ID (e.g. databricks-claude-sonnet-5-5)",
    manualAddButton: "+ Add",
    manualAddDuplicate: (id: string) => `Model "${id}" is already in the library for this provider`,
    noSelected: "No models selected yet",
    addSelected: "Add selected models",
    removeSelected: "Remove selected models",
    rescan: "Rescan all providers",
    clickUpdate: "Click UPDATE to scan providers",
    title: "MODEL LIBRARY",
    loading: "Loading...",
    modelsAdded: "✓ Models added",
    errorPrefix: "ERROR: ",
    test: "TEST",
    testing: "Test…",
    testSavedConfig: "Tests the saved configuration",
    testDraftConfig: "Tests the entered configuration (including the unsaved key)",
    testSuccess: (n: number, s: number) => `✓ Connected — ${n} model${n > 1 ? "s" : ""} · ${s.toFixed(1)} s`,
    testFailure: (message: string) => `✗ Failed — ${message}`,
    apiKeyStoredPlaceholder: "•••••••• (key saved)",
    apiKeyKeepHint: "Leave empty to keep the current key",
    addProvider: "ADD PROVIDER",
    editProvider: "EDIT PROVIDER",
    save: "SAVE",
    add: "ADD",
    baseUrl: "BASE URL",
    apiKey: "API KEY",
    maxConcurrentCalls: "CONCURRENT CALLS",
    maxConcurrentCallsHelp: "Number of LLM calls run in parallel to this provider; extra calls wait their turn. Default: 3.",
    maxConcurrentCallsError: (max: number) => `Enter an integer between 1 and ${max}.`,
    myProvider: "My Provider",
    filterModels: "Filter models by name...",
    filter: "filter:",
    vision: "Vision",
    audio: "Audio",
    reasoning: "Reasoning",
    overrideAuto: "Auto",
    overrideYes: "Yes",
    overrideNo: "No",
    capabilitiesHelp: "Auto = auto-detected · Yes/No = manually forced (use when detection fails, e.g. GLM vision models)",
    contextWindow: "Context window",
    ctx: "Ctx:",
    maxOut: "Max out:",
    // OUTPUT CAP indication shown under the "max out" field.
    // Values come from the server (backend/src/pi/output-cap.ts).
    outputCap: {
      title: "OUTPUT CAP",
      window: (n: string) => `Context window: ${n}`,
      marginAuto: (n: string) => `Automatic margin: ${n}`,
      marginSet: (n: string) => `Configured margin: ${n}`,
      cap: (n: string) => `Cap (window − margin, empty input): ${n}`,
      effective: (n: string) => `Effective maximum: ${n}`,
      clamped: (n: string) => `capped at ${n}`,
      windowUnknown: "Unknown window — no cap",
      noMax: "No declared max output (the provider decides)",
      perRequest: "The real limit changes on every request: window − what the conversation already holds.",
      marginLink: "Margin is set in Settings → General → ⤒ OUTPUT CAP",
      marginLinkButton: "Set the output margin →",
    },
    saveInline: "Save",
    cancelInline: "Cancel",
    hint: "★ = default model · 👁️ vision · 🧠 reasoning · ✎ edit context/max tokens",
    noProvidersAdd: "No providers configured. Add one to get started.",
    connectionFailed: "Connection failed",
    scanned: (n: number, m: number, u: number) => `✓ Scanned ${n} provider(s), found ${m} model(s)${u > 0 ? `, updated ${u} existing` : ''}`,
  },

  // ── CBM Stats (C2) ──
  cbmStats: {
    title: "CODE STATS",
    refresh: "Refresh",
    selectAll: "All",
    selectAllBtn: "Select all",
    selectedCount: (n: number, total: number) => `${n}/${total} project${n > 1 ? "s" : ""} selected`,
    analyzing: "Analyzing...",
    scanning: "Scanning project files...",
    codeFiles: "Code files",
    codeLines: "Lines of code",
    totalLines: "Total lines",
    size: "Project size",
    blankLines: "Blank lines",
    config: "Config",
    languages: "Languages",
    topFiles: "Top files",
    lines: "lines",
    filesCount: (lang: string, n: number) => `${lang} (${n} file${n > 1 ? "s" : ""})`,
    catCode: "Code",
    catAsset: "Asset",
    catConfig: "Config",
    catAll: "All",
    search: "Search…",
    colFile: "File",
    colType: "Type",
    colLines: "Lines",
    colSize: "Size",
    moreFiles: (n: number) => `${n} more files (filter to refine)`,
    error: "Error",
    noAccessible: "No accessible project",
  },

  // ── Graph 3D (C2) ──
  graph3d: {
    title: "CODEBASE GRAPH 3D",
    serverNotRunning: "— Server not running. Start a Pi session to index the project.",
    openNewTab: "Open in new tab (direct)",
    reload: "Reload",
    close: "Close",
    loading: "Loading 3D graph...",
    notAvailable: "⚠ Graph server not available",
    notAvailableDesc: "The codebase-memory-mcp binary needs to be running to display the 3D graph.\n\nIt starts automatically when you open a Pi chat session.\n\nIf the binary is not installed yet, it will be downloaded on first session start (~15 MB).",
    retry: "Retry",
    iframeTitle: "Codebase 3D Graph",
  },

  // ── Add Project ──
  addProject: {
    title: "Add Project",
    name: "Name",
    storage: "Storage",
    local: "Local",
    ssh: "SSH",
    versioning: "Versioning",
    git: "Git",
    standalone: "Standalone",
    gitProvider: "Provider",
    github: "GitHub",
    gitlab: "GitLab",
    other: "Other",
    remote: "Remote URL",
    create: "CREATE",
    cancel: "CANCEL",
    smbNas: "SMB/NAS",
    newProject: "+ NEW PROJECT",
    step: (n: number, total: number) => `Step ${n}/${total}`,
    parentDirectory: "Parent Directory",
    parentDirectoryHint: "(optional — defaults to /projects)",
    willCreate: (dir: string, name: string) => `Will create: ${dir}/${name}`,
    linked: "Linked",
    linkedDescription: "Groups several local projects into a single workspace — the LLM works inside the sub-projects' folders, and each project keeps its own git (separate commit/push).",
    linkedSelectHint: "Select at least 2 local projects to link",
    linkedSelectedCount: (n: number) => `${n} project(s) selected — minimum 2`,
    linkedNoCandidates: "No local projects available to link (create the sub-projects first).",
    namePlaceholder: "(name)",
    inputNamePlaceholder: "my-awesome-project",
    sshUserPlaceholder: "root",
    gitRemotePlaceholder: "https://github.com/user/repo.git",
    gitBranchPlaceholder: "main",
    sshConfiguration: "SSH CONFIGURATION",
    host: "Host",
    port: "Port",
    username: "Username",
    sshKeyPath: "SSH Key Path (optional)",
    remoteWorkingDirectory: "Remote Working Directory",
    smbNasConfiguration: "SMB / NAS CONFIGURATION",
    sharePath: "Share Path",
    mountPoint: "Mount Point",
    password: "Password",
    gitConfiguration: "GIT CONFIGURATION",
    defaultBranch: "Default Branch",
    gitDescription: "Pi will manage pull/push/sync for this project.",
    standaloneDescription: "No Git integration. Files are managed manually.",
    summary: "SUMMARY",
    pathLabel: "Path:",
    back: "BACK",
    next: "NEXT",
    errNameRequired: "Project name is required",
    errRemoteWorkingDirRequired: "Remote working directory is required",
    errMountPointRequired: "Mount point is required",
    errGitRemoteRequired: "Git remote URL is required",
    createFailed: "Failed to create project",
    conflictWarning: (dir: string) => `The directory "${dir}" is not empty. Cloning a repository here may cause conflicts.`,
    gitToken: "Access token (optional)",
    gitTokenHint:
      "Stored (encrypted) for the repository host BEFORE the clone. Required for a private repository; leave empty for a public one.",
    gitTokenPlaceholderGitlab: "glpat-xxxxxxxxxxxxxxxxxxxx",
    gitTokenPlaceholderGithub: "ghp_xxxxxxxxxxxxxxxxxxxx",
    gitTokenPlaceholderGeneric: "access token",
    errGitTokenSaveFailed: "Failed to save the token — the project was not created",
    gitBranchAuto: "default branch",
    gitBranchHint:
      "Leave empty to use the remote repository's default branch (main, master, develop…).",
  },

  // ── Delete Project ──
  deleteProject: {
    title: "DELETE PROJECT",
    localProject: "📁 Local project",
    remoteProject: "🌐 Remote project",
    project: "📁 Project",
    intro: "This action will remove the project from Pi-Web.",
    chooseCarefully: "Choose carefully:",
    chooseCarefullyRest: "you can keep the files or delete them permanently.",
    remoteNotAffected: "Remote content will NOT be affected",
    remoteNotAffectedRest: "(GitHub repos, SSH servers, SMB shares remain untouched).",
    cancel: "CANCEL",
    deleteKeepFiles: "Delete project",
    keepFilesSuffix: "— keep files",
    deleteWithFiles: "Delete project + files",
    permanentSuffix: "— permanent",
    remoteSafetyNote:
      "💡 Remote content is always preserved. Only the local project configuration is removed.",
  },

  // ── Commit & Push ──
  commitPush: {
    linkedTitle: "Linked project — one commit per sub-repo",
    linkedHint: "Commit messages will be generated separately by the AI for each repository on push.",
    linkedSkipped: "no changes",
    linkedError: "failed",
    linkedPushAll: "Commit & Push all repositories",
    linkedResult: "Result per repository",
    linkedNothing: "No repository has changes to commit.",
    generate: "Generate AI",
    push: "PUSH",
    pushing: "PUSHING...",
    commitMode: "commit mode",
    session: "session",
    registry: "registry",
    aiDisabled: "AI commit disabled — no model configured",
    pushedOk: "Changes pushed successfully!",
    nothingPushed: "Nothing was pushed to the remote",
    closingSoon: "Window closes in a moment — hover over it to keep it open",
    closeCancelled: "Auto-close cancelled — the window stays open",
    header: "PUSH TO REMOTE",
    analyzing: "Analyzing changes...",
    changesDetected: "CHANGES DETECTED",
    nothingToCommit: "Nothing to commit locally. Will push any existing commits.",
    moreFiles: (n: number) => `+${n} more files`,
    subjectLabel: "SUBJECT",
    subjectPlaceholder: "Update: changes",
    bodyLabel: "BODY (optional)",
    bodyPlaceholder: "Detailed description of changes...",
    willStage: "This will stage all changes, commit, and push to",
    stagedCount: (n: number) => `${n} staged`,
    modifiedCount: (n: number) => `${n} modified`,
    createdCount: (n: number) => `${n} new`,
    deletedCount: (n: number) => `${n} deleted`,
    aiGenerated: "✓ AI generated",
    aiGenerate: "Generate with AI",
    aiFallback: "AI could not generate a message. Using default.",
    subjectRequired: "Subject is required",
    // Per-repo result (linked project) + AI generation
    linkedResultCount: (count: number, ahead: number) =>
      `${count} change(s) · ahead ${ahead}`,
    noModel: "No model configured — add one in Model Library",
    generatingWith: (provider: string, modelId: string) =>
      `Generating commit message with ${provider}/${modelId}...`,
    cancel: "CANCEL",
  },

  // ── Git Panel ──
  gitPanel: {
    linkedProjects: "Linked projects",
    pushAll: "Push All",
    cbmUpdate: "Update CBM",
    cbmUpdating: "CBM indexing…",
    cbmUpdateTitle:
      "Reindex the CBM graph for the current project (all sub-projects in linked mode)",
    cbmUpdateDone: (n: number) => `CBM up to date — ${n} repository(ies) indexed`,
    cbmUpdateFailed: "CBM indexing failed",
    refresh: "Refresh git status",
    emptyLinked: "No linked projects to show — add sub-projects in the linked project menu.",
    pull: "Pull",
    push: "Push",
    notRepo: "Not a git repository",
    // ── Compact row / detail (option A: auto-expand by git state) ──
    expandSection: "Expand section",
    collapseSection: "Collapse section",
    loading: "Loading...",
    fetchError: "Failed to load git status",
    upToDate: "Up to date",
    workingChanges: "Pending changes",
    lastFetch: "Status freshness",
    // ── Vérification du DISTANT (fetch) : trois états distincts ──
    // « Up to date » n'est affiché que si le distant a été consulté il y a peu.
    checkUpdates: "Check for updates",
    checkUpdatesTitle:
      "Fetch the remote and re-compare now (ignores the 1-minute anti-spam delay)",
    checking: "Checking the remote…",
    checkedAgo: (ago: string) => `Checked ${ago}`,
    upToDateChecked: (ago: string) => `Up to date — remote checked ${ago}`,
    notVerified: "Not verified",
    notVerifiedHint:
      "The remote has not been queried — the status may be out of date. Use “Check for updates”.",
    staleHint: "The remote has not been queried recently — use “Check for updates”.",
    fetchReasonNoRemote: "no remote configured",
    fetchReasonAuth: "credentials required",
    fetchReasonNetwork: "remote unreachable",
    fetchReasonTimeout: "the remote did not answer",
    fetchReasonOther: "the check failed",
    fetchFailed: (reason: string) => `Not verified — ${reason}`,
    pushTitle: "Stage all → commit → push",
    pullTitle: "git pull",
    ahead: (n: number) => `${n} ahead`,
    behind: (n: number) => `${n} behind`,
    modified: (n: number) => `${n} modified`,
    created: (n: number) => `${n} new`,
    deleted: (n: number) => `${n} deleted`,
    staged: (n: number) => `${n} staged`,
    conflicts: (n: number) => `${n} conflict${n > 1 ? "s" : ""}`,
    filesMore: (n: number) => `+${n} more files`,
    dirEmpty: "Directory is empty — ready to clone",
    dirNotEmpty: "Directory not empty — cannot clone. Initialize git and add the remote instead.",
    cloneRepo: "Clone Repository",
    gitInitRemote: "git init + Add Remote",
    timeNow: "just now",
    timeMin: (n: number) => `${n}m ago`,
    timeHour: (n: number) => `${n}h ago`,
    timeDay: (n: number) => `${n}d ago`,
    forgetCredentials: "Forget credentials",
    // The store key is the HOSTNAME: the label says so explicitly.
    forgetCredentialsTitle: (host: string) =>
      `Deletes the ${host} token — this affects ALL repositories hosted on ${host}`,
    forgetCredentialsNone: (host: string) => `No credentials stored for ${host} — nothing to forget`,
    credentialsForgotten: (host: string) =>
      `Credentials forgotten for ${host} — your next push will ask for them again`,
    credentialsAlreadyEmpty: (host: string) => `No credentials were stored for ${host}`,
    forgetHostAction: (host: string) => `Forget ${host} credentials`,
    forgetHostTitle: (host: string) => `Deletes the ${host} token for ALL its repositories`,
    forgetHostConfirm: "Forget for the whole host",
    forgetting: "Forgetting…",
    forgetHostWarning: (host: string) =>
      `The token is stored per HOST, not per repository: this clears the ${host} credentials. ` +
      `ALL repositories hosted on ${host} (not just this one) will ask for credentials on the next push.`,
    forgetHostHint: "Use this when the token must change (missing scopes, revoked token…).",
  },

  // ── Git: fetch errors (anti-HTML guard) ──
  git: {
    sessionExpired: "Session expired — reload the page to sign in again",
    serverError: (status: number) => `Server error (HTTP ${status})`,
    retry: "Retry",
    completedWithoutDetails: "Completed — no details returned by the server",
    credentialsSaved: "Credentials saved — click PUSH to retry",
    authLimitReached: (max: number) =>
      `credentials were asked ${max} times without success: check the message above (wrong token, SSH remote, network) before trying again`,
    // "GIT AUTHENTICATION REQUIRED" modal
    auth: {
      title: "GIT AUTHENTICATION REQUIRED",
      intro:
        "The remote repository requires authentication. Enter your credentials to enable push/pull operations.",
      tokenRequired: "The access token is required",
      usernameOptional: "USERNAME (OPTIONAL)",
      usernameOptionalHint:
        "Leave empty: Pi-Web picks the value expected by the host (oauth2 for GitLab, x-access-token for GitHub) — an access token has no username.",
      saveFailed: "Failed to save credentials",
      githubHint1: "GitHub requires a",
      githubPat: "Personal Access Token (PAT)",
      githubHint2: "instead of your password. Create one at",
      githubHint3: "(select",
      githubScopeRepo: "repo",
      githubHint4: "scope).",
      gitlabHint1: "GitLab requires an",
      gitlabToken: "Access Token",
      gitlabHint2: "instead of your password. Create one at",
      gitlabHint3: "(select",
      gitlabScope: "write_repository",
      gitlabHint4: "scope).",
      otherHint1: "Most git hosts require a",
      otherToken: "token",
      otherHint2: "instead of your account password for HTTPS authentication.",
      credsHint1:
        "Credentials are saved encrypted (AES-256-GCM) in Pi-Web's data volume (",
      credsFile: ".data/credentials.enc",
      credsHint2:
        ") — never in the repository and never in the remote URL. Use “Forget credentials” in the Git panel to delete them.",
      sshRemote1: "This repository uses an",
      sshRemoteSsh: "SSH",
      sshRemote2: "remote (",
      sshRemote3: ").",
      sshTokenHint:
        "A token can only be used over HTTPS. Switch the remote first, then save your token:",
      passwordLabel: "PASSWORD / TOKEN",
      placeholderGithubUser: "your-github-username",
      placeholderGitlabUser: "your-gitlab-username",
      placeholderUser: "username",
      placeholderToken: "token or password",
      patHint1: "Use a PAT with",
      patScopeRepo: "repo",
      patHint2: "scope — classic or fine-grained.",
      cancel: "CANCEL",
      save: "SAVE",
      saving: "SAVING...",
    },
    // "GIT IDENTITY REQUIRED" modal
    identity: {
      title: "GIT IDENTITY REQUIRED",
      intro:
        "Git needs your name and email to create commits. This will be saved in the repository config.",
      nameEmailRequired: "Both name and email are required",
      saveFailed: "Failed to set identity",
      nameLabel: "NAME",
      emailLabel: "EMAIL",
      save: "SAVE & RETRY",
    },
  },

  // ── SKILLS panel (list + SKILL.md editor) ──
  skillsPanel: {
    title: "SKILLS",
    refresh: "Refresh the list",
    newSkill: "NEW",
    createTitle: "NEW SKILL",
    createName: "Name (lowercase, digits, hyphens)",
    createDescription: "Description (usage, triggers…)",
    createBtn: "CREATE",
    createHint: "Creates a folder + SKILL.md in ~/.pi/agent/skills/. The next agent session will load it.",
    invalidName: "Invalid name: lowercase a-z, digits and hyphens only (≤ 64 chars, no “--”).",
    descriptionRequired: "A description is required.",
    empty: "No skill installed in ~/.pi/agent/skills.",
    noDescription: "(no description)",
    invalid: "⚠ Invalid file:",
    statusBundled: "BUNDLED",
    statusEcosystem: "ECOSYSTEM",
    statusGenerated: "GENERATED",
    statusCustom: "CUSTOM",
    modified: "MODIFIED",
    modifiedTitle: "This copy differs from its reference version (bundled or ecosystem).",
    enabled: "Enabled — click to disable",
    disabled: "Disabled — click to enable",
    edit: "Edit file",
    back: "Back to list",
    save: "SAVE",
    saved: "✓ SAVED",
    restore: "RESTORE ORIGINAL",
    restoreConfirm: "CONFIRM?",
    restoreHintBundled: "Your copy has diverged: restoring replaces your version with the file bundled in the Pi-Web repository.",
    restoreHintEcosystem: "Your copy has diverged: restoring replaces your version with the original ecosystem file.",
    generatedLockedTitle: "GENERATED SKILL — READ ONLY",
    generatedLockedBody: "Written by the CBM tool and rewritten on every update: any edit would be lost. To ignore it, disable it instead.",
    reloadTitle: "Files are re-read at the agent's next session.",
    reloadNeeded: "Changes saved — reload the session to apply them now.",
    reload: "RELOAD SESSION",
    reloading: "RELOADING…",
    reloaded: "✓ RELOADED",
    dirty: "Unsaved changes",
    noChanges: "No changes",
    readOnly: "Read-only",
  },

  // ── Terminal ──
  terminal: {
    selectProject: "Select a project to open terminal...",
    processExited: (code: number) => `[Process exited with code ${code}]`,
    autoRestarting: "[Auto-restarting terminal...]",
  },

  // ── File Explorer ──
  files: {
    title: "FILES",
    explorer: {
      selectProject: "Select a project to browse files...",
      selectFile: "Select a file to preview",
      referenceInPrompt: "Reference this file in next prompt",
      refLabel: "Ref",
      selectAll: "Select all files",
      upload: "Upload files",
      downloadSelected: "Download selected",
      downloadFile: "Download file",
      refresh: "Refresh",
      selectedCount: (n: number) => `${n} selected`,
      clear: "CLEAR",
      resize: "Resize",
      edit: "EDIT",
      editTitle: "Edit file",
      save: "SAVE",
      saving: "SAVING...",
      saveTitle: "Save changes",
      cancel: "CANCEL",
      cancelTitle: "Cancel editing",
      browseFailed: "Failed to browse",
      loadFileFailed: "Failed to load file",
      saveFailed: "Save failed",
      uploadFailed: "Upload failed",
    },
    browser: {
      refresh: "Refresh",
      empty: "Empty directory",
      folderNamePlaceholder: "folder name...",
      newFolder: "New Folder",
      selected: "Selected",
      navigateToPick: "Navigate to pick",
      browseFailed: "Failed to browse directory",
      createFolderFailed: "Failed to create folder",
    },
  },

  // ── Memory (Lot M3) ──
  memory: {
    globalSectionTitle: "GLOBAL MEMORY",
    globalSectionDesc: "User profile: preferences and conventions valid across all projects.",
    projectSectionTitle: "PROJECT MEMORY",
    projectSectionDesc: "Decisions and patterns of the active project, re-injected in its sessions.",
    noActiveProject: "No active project — select a project to manage its memory.",
    loading: "Loading…",
    loadError: "Failed to load memories",
    empty: "No memories yet.",
    add: "Add",
    edit: "Edit",
    delete: "Delete",
    cancel: "Cancel",
    save: "SAVE",
    saving: "SAVING…",
    formNewTitle: "NEW MEMORY",
    formEditTitle: "EDIT MEMORY",
    titleLabel: "Title",
    contentLabel: "Content",
    typeLabel: "Type",
    tagsLabel: "Tags",
    tagsHint: "comma-separated",
    placeholderTitle: "E.g. Use pnpm instead of npm",
    placeholderContent: "Detailed memory content…",
    placeholderTags: "build, docker, tests",
    typePreference: "Preference",
    typeDecision: "Decision",
    typePattern: "Pattern",
    errTitleRequired: "Title is required",
    errContentRequired: "Content is required",
    updatedLabel: "Updated",
    entriesCount: (n: number) => `${n} memor${n > 1 ? "ies" : "y"}`,
    confirmDelete: (title: string) => `Delete "${title}"?`,
    confirmYes: "Confirm",
    feedbackSaved: "✓ Memory saved",
    feedbackDeleted: "✓ Memory deleted",
    errSave: "Failed to save memory",
    errDelete: "Failed to delete memory",
    warnRenameDuplicate: "Memory saved, but the old entry could not be deleted: it remains as a duplicate (clean it up manually).",
    errSummaryProtected: "Deletion refused: compaction checkpoint (\"summary\" type) managed by the compaction-checkpoint extension.",
  },

  // ── Markdown rendering (chat + file explorer) ──
  markdown: {
    loadExternalImage: "Click to load image",
    imageLoadFailed: "Image failed to load",
  },

  // ── Thinking Block ──
  thinkingBlock: {
    copy: "Copy",
    copied: "Copied!",
    thinking: "Thinking",
  },
};
