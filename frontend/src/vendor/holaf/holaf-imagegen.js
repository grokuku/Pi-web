/* ═══════════════════════════════════════════════════════════════════════════
 * Holaf UI — Brique HolafImagegen · version 0.1.0
 * ─────────────────────────────────────────────────────────────────────────────
 * Panneau « générer une image » — PUREMENT INTERFACE, GÉNÉRIQUE et
 * INSTANCIABLE (zéro état de module hors le <style> partagé). Elle ne connaît
 * QUE :
 *   - une liste de FORMATS injectée (ratio/format de sortie) ;
 *   - une liste de STYLES injectée (les « workflows » de l'hôte) ;
 *   - des `labels` (défauts neutres en anglais, surchargeables — l'hôte garde
 *     SON i18n) ;
 *   - UN SEUL callback métier `onGenerate(request, ctx)` qui sait, lui, quoi
 *     faire (appel HTTP, outil d'agent, file locale…) et peut rendre :
 *       · une Promise<result|error>  → la brique pilote les états ;
 *       · un objet résultat          → succès immédiat ;
 *       · `false`                    → refus explicite : retour à `idle` ;
 *       · rien (undefined)           → l'hôte pilotera lui-même les états avec
 *         `setResult()` / `setError()` (mode « je gère »).
 *
 * Elle apporte, sans rien savoir du métier :
 *   - un CŒUR PUR testable sans DOM : `STATES`, `normalizeOptions`,
 *     `createState`, `reduce(state, action)`, `canGenerate`, `composeRequest`,
 *     `normalizeResult`, `normalizeError` — toutes fonctions sans effet de bord ;
 *   - le RENDU DOM associé : champ scène (textarea), sélecteurs format/style,
 *     bouton Générer, bouton Annuler, zone de statut (`role="status"`),
 *     erreur (`role="alert"`), et le résultat (image + légende + bouton
 *     « ouvrir » optionnel) ;
 *   - les ÉTATS : `idle` → `running` → `ready` | `error` (retour à `idle` par
 *     `reset` ou en éditant après une erreur) ;
 *   - les GARDE-FOUS : pendant `running`, le formulaire est VERROUILLÉ (toute
 *     édition est ignorée par `reduce`), un résultat/erreur périmé (après
 *     annulation ou destruction) est IGNORÉ, et chaque génération porte un
 *     `AbortSignal` (aborté par Annuler / destroy) ;
 *   - AUCUN `innerHTML` : tout le texte passe par `textContent` / `value`.
 *
 * Zéro dépendance runtime, aucun import croisé.
 *
 * CSS-INJECTANTE : getCss() expose le CSS complet ; l'option
 * { css: { injectStyles:false, nonce } } (ou HolafImagegen.configure /
 * setStyleNonce) contrôle l'injection. CSS scopé sous .holaf-imagegen-* et
 * variables --hg-* posées sur la racine du panneau, JAMAIS sur :root. Chaque
 * variable retombe sur un token d'hôte (`--holaf-*`) PUIS sur un repli hex
 * obligatoire — sans aucun thème chargé, le panneau reste lisible.
 *
 * Fichier DUAL : IIFE (export ESM + global `window.HolafImagegen`) — se charge
 * via <script type="module"> ou `import { HolafImagegen } from …`.
 *
 * VOLONTAIREMENT ABSENT (reste à l'hôte) : l'URL/le transport, la connaissance
 * des workflows (noms, graphe, consignes), la destination des fichiers, la
 * visionneuse plein écran du résultat (l'hôte branche `onOpenImage`), la
 * composition métier de la demande (il la fournit via `compose`).
 * ═════════════════════════════════════════════════════════════════════════ */

const VERSION = "0.1.0";

const HolafImagegen = (function () {
    "use strict";

    const CSS_ID = "holaf-imagegen-style";

    // ─── CSS auto-injecté (une seule fois pour tout le module) ──────────────
    // Classes scopées .holaf-imagegen-* ; variables --hg-* posées sur la RACINE
    // de chaque panneau, jamais sur :root. Chaque variable retombe sur un token
    // holaf puis sur un repli HEX (obligatoire : les hôtes ne définissent pas
    // tous les mêmes clés).
    const CSS = `
.holaf-imagegen {
    box-sizing: border-box;
    width: 100%;
    font-size: 13px;
    color: var(--hg-text, var(--holaf-text, #c0c0c0));
    --hg-text: var(--holaf-text, #c0c0c0);
    --hg-strong: var(--holaf-text-bright, #e8eaf0);
    --hg-muted: var(--holaf-text-muted, #a8adbd);
    --hg-border: var(--holaf-border, #2a2a33);
    --hg-surface: var(--holaf-surface-elev, #16161a);
    --hg-input-bg: var(--holaf-code-inline-bg, rgba(0, 0, 0, 0.3));
    --hg-accent: var(--holaf-accent, #f29a2d);
    --hg-accent-text: var(--holaf-accent-text, #101010);
    --hg-danger: var(--holaf-danger, #f87171);
    --hg-ok: var(--holaf-ok, #34d399);
    --hg-radius: var(--holaf-radius-sm, 4px);
}
.holaf-imagegen-title {
    margin: 0 0 8px 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--hg-strong);
}
/* L'attribut hidden DOIT gagner contre les display explicites ci-dessous
   (sinon le bloc résultat, le spinner et l'erreur restent visibles à vide). */
.holaf-imagegen [hidden] { display: none !important; }
.holaf-imagegen-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
}
.holaf-imagegen-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    min-width: 0;
}
.holaf-imagegen-label {
    font-size: 11px;
    color: var(--hg-muted);
}
.holaf-imagegen-scene,
.holaf-imagegen-select {
    box-sizing: border-box;
    width: 100%;
    background: var(--hg-input-bg);
    border: 1px solid var(--hg-border);
    border-radius: var(--hg-radius);
    color: var(--hg-strong);
    font-family: inherit;
    font-size: 12px;
    padding: 6px 8px;
}
.holaf-imagegen-scene {
    min-height: 64px;
    resize: vertical;
    line-height: 1.4;
}
.holaf-imagegen-scene:focus,
.holaf-imagegen-select:focus {
    outline: 1px solid var(--hg-accent);
    outline-offset: -1px;
}
.holaf-imagegen-scene:disabled,
.holaf-imagegen-select:disabled {
    opacity: 0.6;
    cursor: not-allowed;
}
.holaf-imagegen-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    width: 100%;
}
.holaf-imagegen-row > .holaf-imagegen-field {
    flex: 1 1 160px;
}
.holaf-imagegen-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
.holaf-imagegen-button {
    background: var(--hg-input-bg);
    border: 1px solid var(--hg-border);
    border-radius: var(--hg-radius);
    color: var(--hg-text);
    font-family: inherit;
    font-size: 12px;
    padding: 6px 12px;
    cursor: pointer;
}
.holaf-imagegen-button--primary {
    background: var(--hg-accent);
    border-color: var(--hg-accent);
    color: var(--hg-accent-text);
    font-weight: 600;
}
.holaf-imagegen-button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
}
.holaf-imagegen-spinner {
    display: inline-block;
    width: 12px;
    height: 12px;
    border: 2px solid var(--hg-border);
    border-top-color: var(--hg-accent);
    border-radius: 50%;
    animation: holaf-imagegen-spin 0.9s linear infinite;
}
@keyframes holaf-imagegen-spin {
    to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
    .holaf-imagegen-spinner { animation: none; }
}
.holaf-imagegen-status {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 16px;
    font-size: 11px;
    color: var(--hg-muted);
}
.holaf-imagegen-status:empty { display: none; }
.holaf-imagegen-error {
    box-sizing: border-box;
    width: 100%;
    margin-top: 6px;
    padding: 6px 8px;
    border: 1px solid var(--hg-danger);
    border-radius: var(--hg-radius);
    color: var(--hg-danger);
    font-size: 11px;
    word-break: break-word;
}
.holaf-imagegen-result {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 100%;
}
.holaf-imagegen-image {
    display: block;
    max-width: 100%;
    max-height: 320px;
    object-fit: contain;
    border: 1px solid var(--hg-border);
    border-radius: var(--hg-radius);
    background: var(--hg-surface);
}
.holaf-imagegen-image--clickable { cursor: pointer; }
.holaf-imagegen-caption {
    font-size: 11px;
    color: var(--hg-muted);
    word-break: break-word;
}
`;

    // ─── Nonce CSP (OPTIONNEL) ───────────────────────────────────────────────
    let styleNonce = null;
    // Nombre d'instances VIVANTES ayant demandé l'injection : le <style> n'est
    // retiré qu'à la destruction de la DERNIÈRE (les instances partagent l'id).
    let liveInstances = 0;
    // Défaut global d'injection (configure).
    let injectStylesGlobal = true;

    function normalizeNonce(value) {
        if (value === null || value === undefined || value === "") return null;
        return String(value);
    }
    function readNonce(el) {
        if (typeof el.nonce === "string") return normalizeNonce(el.nonce);
        return normalizeNonce(el.getAttribute("nonce"));
    }
    function setStyleNonce(nonce) { styleNonce = normalizeNonce(nonce); }

    function ensureCss(nonceOpt) {
        if (typeof document === "undefined") return;
        const effective = nonceOpt === undefined ? styleNonce : normalizeNonce(nonceOpt);
        let style = document.getElementById(CSS_ID);
        const current = style ? readNonce(style) : null;
        if (style && current === effective) return;
        if (style && style.parentNode) style.parentNode.removeChild(style);
        style = document.createElement("style");
        style.id = CSS_ID;
        if (effective) style.setAttribute("nonce", effective);
        style.textContent = CSS;
        document.head.appendChild(style);
    }

    function removeCss() {
        if (typeof document === "undefined") return;
        const style = document.getElementById(CSS_ID);
        if (style && style.parentNode) style.parentNode.removeChild(style);
    }

    // CSS COMPLET — à servir comme fichier .css quand injectStyles:false.
    function getCss() { return CSS; }

    function configure(opts) {
        opts = opts || {};
        if (opts.injectStyles !== undefined) injectStylesGlobal = opts.injectStyles !== false;
        if (opts.nonce !== undefined) setStyleNonce(opts.nonce);
    }

    // ─── Libellés par défaut (neutres, en anglais — l'hôte surcharge) ────────
    const DEFAULT_LABELS = {
        title: "",
        scene: "Scene",
        scenePlaceholder: "",
        format: "Format",
        workflow: "Style",
        generate: "Generate",
        cancel: "Cancel",
        running: "Generating…",
        ready: "Done",
        open: "Open",
        error: "Generation failed",
        imageAlt: "Generated image",
    };

    // ─── CŒUR PUR (aucun DOM, aucun effet de bord) ───────────────────────────
    const STATES = Object.freeze(["idle", "running", "ready", "error"]);

    function toText(value) {
        if (value === null || value === undefined) return "";
        return typeof value === "string" ? value : String(value);
    }

    function toInt(value, fallback) {
        const n = typeof value === "number" ? value : parseFloat(value);
        return Number.isFinite(n) ? Math.trunc(n) : fallback;
    }

    function isPlainObject(value) {
        return !!value && typeof value === "object" && !Array.isArray(value);
    }

    function isKnownState(value) {
        return typeof value === "string" && STATES.indexOf(value) !== -1;
    }

    /** Normalise une liste de choix (formats ou styles) en `{id,label,…}`. */
    function normalizeChoices(raw, extraKeys) {
        const list = Array.isArray(raw) ? raw : [];
        const out = [];
        const seen = Object.create(null);
        for (const item of list) {
            let id = "";
            let label = "";
            let rest = null;
            if (typeof item === "string") {
                id = item;
                label = item;
            } else if (isPlainObject(item)) {
                id = toText(item.id) || toText(item.label) || toText(item.name);
                label = toText(item.label) || toText(item.name) || id;
                rest = item;
            }
            id = id.trim();
            if (!id || seen[id]) continue;
            seen[id] = true;
            const entry = { id, label: label.trim() || id };
            if (rest && extraKeys) {
                for (const key of extraKeys) {
                    const v = rest[key];
                    if (key === "width" || key === "height") {
                        const n = toInt(v, 0);
                        if (n > 0) entry[key] = n;
                    } else {
                        const t = toText(v);
                        if (t) entry[key] = t;
                    }
                }
            }
            out.push(entry);
        }
        return out;
    }

    /** Id valide parmi une liste (sinon le premier, sinon chaîne vide). */
    function pickId(requested, choices) {
        const wanted = toText(requested);
        if (wanted && choices.some((c) => c.id === wanted)) return wanted;
        return choices.length > 0 ? choices[0].id : "";
    }

    function pickChoice(choices, id) {
        for (const c of choices) if (c.id === id) return c;
        return null;
    }

    /** Options normalisées (formats, styles, libellés, sélection initiale). */
    function normalizeOptions(rawOptions) {
        const o = isPlainObject(rawOptions) ? rawOptions : {};
        const formats = normalizeChoices(o.formats, ["width", "height", "ratio"]);
        const workflows = normalizeChoices(o.workflows, ["description"]);
        const labels = Object.assign({}, DEFAULT_LABELS);
        if (isPlainObject(o.labels)) {
            for (const key of Object.keys(DEFAULT_LABELS)) {
                if (o.labels[key] !== undefined && o.labels[key] !== null) {
                    labels[key] = toText(o.labels[key]);
                }
            }
        }
        const maxSceneChars = Math.max(0, toInt(o.maxSceneChars, 2000));
        const css = isPlainObject(o.css) ? o.css : {};
        return {
            formats,
            workflows,
            labels,
            maxSceneChars,
            scene: toText(o.scene),
            format: pickId(o.format, formats),
            workflow: pickId(o.workflow, workflows),
            compose: typeof o.compose === "function" ? o.compose : null,
            onGenerate: typeof o.onGenerate === "function" ? o.onGenerate : null,
            onSubmit: typeof o.onSubmit === "function" ? o.onSubmit : null,
            onOpenImage: typeof o.onOpenImage === "function" ? o.onOpenImage : null,
            onCancel: typeof o.onCancel === "function" ? o.onCancel : null,
            injectStyles: css.injectStyles !== undefined
                ? css.injectStyles !== false
                : (o.injectStyles !== undefined ? o.injectStyles !== false : injectStylesGlobal),
            nonce: css.nonce !== undefined ? css.nonce : o.nonce,
        };
    }

    /** État initial (pur). */
    function createState(rawOptions) {
        const opts = normalizeOptions(rawOptions);
        return {
            status: "idle",
            scene: opts.scene,
            format: opts.format,
            workflow: opts.workflow,
            result: null,
            error: null,
        };
    }

    /** Résultat normalisé : `{url, caption, width, height}` ou `null`. */
    function normalizeResult(raw) {
        if (typeof raw === "string") {
            const url = raw.trim();
            return url ? { url, caption: "", width: null, height: null } : null;
        }
        if (!isPlainObject(raw)) return null;
        const url = (toText(raw.url) || toText(raw.src) || toText(raw.imageUrl)).trim();
        if (!url) return null;
        const w = toInt(raw.width, 0);
        const h = toInt(raw.height, 0);
        return {
            url,
            caption: toText(raw.caption),
            width: w > 0 ? w : null,
            height: h > 0 ? h : null,
        };
    }

    /** Erreur normalisée : `{message, code}` ; `null` si rien d'exploitable. */
    function normalizeError(raw, fallbackMessage) {
        const fallback = toText(fallbackMessage);
        if (typeof raw === "string") {
            const message = raw.trim() || fallback;
            return message ? { message, code: "" } : null;
        }
        if (raw instanceof Error) {
            const message = toText(raw.message).trim() || fallback;
            return message ? { message, code: "" } : null;
        }
        if (!isPlainObject(raw)) {
            return fallback ? { message: fallback, code: "" } : null;
        }
        const message = (toText(raw.message) || toText(raw.error) || fallback).trim();
        const code = toText(raw.code).trim();
        if (!message && !code) return null;
        return { message: message || code, code };
    }

    /** Peut-on lancer une génération ? (scène non vide, pas déjà en cours) */
    function canGenerate(state) {
        if (!isPlainObject(state)) return false;
        if (state.status === "running") return false;
        return toText(state.scene).trim() !== "";
    }

    /**
     * Transition PURE. Renvoie le MÊME objet (identité) quand l'action est
     * refusée — jamais d'exception.
     *   { type: "scene", value } | { type: "format", value } | { type: "workflow", value }
     *   { type: "submit" } | { type: "success", result } | { type: "failure", error }
     *   { type: "cancel" } | { type: "reset" }
     */
    function reduce(state, action) {
        if (!isPlainObject(state) || !isPlainObject(action)) return state;
        const type = toText(action.type);
        const running = state.status === "running";

        if (type === "scene" || type === "format" || type === "workflow") {
            if (running) return state; // formulaire verrouillé pendant la génération
            const value = toText(action.value);
            if (value === state[type]) return state;
            const next = Object.assign({}, state, { [type]: value });
            // Éditer après une ERREUR remet le panneau dans son état neutre ;
            // un RÉSULTAT déjà affiché reste visible (on peut relancer).
            if (next.status === "error") {
                next.status = "idle";
                next.error = null;
            }
            return next;
        }

        if (type === "submit") {
            if (!canGenerate(state)) return state;
            return Object.assign({}, state, { status: "running", error: null });
        }

        if (type === "success") {
            if (!running) return state; // résultat périmé (annulé/déjà réglé)
            const result = normalizeResult(action.result);
            if (!result) return state; // résultat inexploitable : no-op
            return Object.assign({}, state, { status: "ready", error: null, result });
        }

        if (type === "failure") {
            if (!running) return state;
            const error = normalizeError(action.error, toText(action.fallback));
            if (!error) return state;
            return Object.assign({}, state, { status: "error", error });
        }

        if (type === "cancel") {
            if (!running) return state;
            return Object.assign({}, state, { status: "idle", error: null });
        }

        if (type === "reset") {
            if (running) return state;
            if (state.status === "idle" && !state.result && !state.error) return state;
            return Object.assign({}, state, { status: "idle", error: null, result: null });
        }

        return state;
    }

    /**
     * Texte de la demande pour l'état courant. Défaut : la scène, trimée.
     * L'hôte fournit `compose(ctx)` pour une composition métier :
     *   ctx = { scene, formatId, workflowId, format, workflow }  (format/workflow
     *   = l'entrée normalisée choisie, ou null).
     */
    function composeRequest(state, rawOptions) {
        const o = isPlainObject(rawOptions) ? rawOptions : {};
        const formats = normalizeChoices(o.formats, ["width", "height", "ratio"]);
        const workflows = normalizeChoices(o.workflows, ["description"]);
        const scene = isPlainObject(state) ? toText(state.scene).trim() : "";
        const formatId = isPlainObject(state) ? toText(state.format) : "";
        const workflowId = isPlainObject(state) ? toText(state.workflow) : "";
        const ctx = {
            scene,
            formatId,
            workflowId,
            format: pickChoice(formats, formatId),
            workflow: pickChoice(workflows, workflowId),
        };
        if (typeof o.compose === "function") {
            try {
                const out = o.compose(ctx);
                if (out !== undefined && out !== null) return toText(out);
            } catch (e) {
                console.error("[HolafImagegen] compose :", e);
            }
        }
        return scene;
    }

    // ─── Utilitaires DOM ─────────────────────────────────────────────────────
    function mk(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined && text !== null) el.textContent = text;
        return el;
    }

    // ─── Instance DOM ────────────────────────────────────────────────────────
    class ImageGen {
        constructor(container, rawOptions) {
            this._container = container && container.nodeType === 1 ? container : null;
            this._opts = normalizeOptions(rawOptions);
            this._state = createState(rawOptions);
            this._handlers = Object.create(null);
            this._controller = null;
            this._destroyed = false;
            this._ownsStyle = false;
            this._build();
            this._sync();
        }

        // ── Construction (une seule fois : pas de clignotement au re-rendu) ──
        _build() {
            const L = this._opts.labels;
            const root = mk("div", "holaf-imagegen");
            root.setAttribute("data-state", this._state.status);
            this._root = root;

            if (L.title) {
                this._titleEl = mk("div", "holaf-imagegen-title", L.title);
                root.appendChild(this._titleEl);
            }

            const form = mk("div", "holaf-imagegen-form");
            form.setAttribute("role", "group");
            if (L.title) form.setAttribute("aria-label", L.title);
            this._form = form;

            // ── Scène ──
            const sceneField = mk("label", "holaf-imagegen-field");
            const sceneLabel = mk("span", "holaf-imagegen-label", L.scene);
            const scene = document.createElement("textarea");
            scene.className = "holaf-imagegen-scene";
            scene.setAttribute("data-role", "scene");
            scene.rows = 3;
            if (L.scenePlaceholder) scene.placeholder = L.scenePlaceholder;
            if (this._opts.maxSceneChars > 0) scene.maxLength = this._opts.maxSceneChars;
            scene.addEventListener("input", () => this._update({ type: "scene", value: scene.value }));
            sceneField.appendChild(sceneLabel);
            sceneField.appendChild(scene);
            form.appendChild(sceneField);
            this._sceneEl = scene;

            // ── Format / style ──
            if (this._opts.formats.length > 0 || this._opts.workflows.length > 0) {
                const row = mk("div", "holaf-imagegen-row");
                if (this._opts.formats.length > 0) {
                    row.appendChild(this._buildSelect(L.format, "format", this._opts.formats));
                }
                if (this._opts.workflows.length > 0) {
                    row.appendChild(this._buildSelect(L.workflow, "workflow", this._opts.workflows));
                }
                form.appendChild(row);
            }

            // ── Actions ──
            const actions = mk("div", "holaf-imagegen-actions");
            const generate = mk("button", "holaf-imagegen-button holaf-imagegen-button--primary", L.generate);
            generate.type = "button";
            generate.setAttribute("data-role", "generate");
            generate.addEventListener("click", () => this._handleGenerate());
            const cancel = mk("button", "holaf-imagegen-button", L.cancel);
            cancel.type = "button";
            cancel.setAttribute("data-role", "cancel");
            cancel.hidden = true;
            cancel.addEventListener("click", () => this._handleCancel());
            actions.appendChild(generate);
            actions.appendChild(cancel);
            form.appendChild(actions);
            this._generateBtn = generate;
            this._cancelBtn = cancel;

            root.appendChild(form);

            // ── Statut (annoncé aux technologies d'assistance) ──
            const status = mk("div", "holaf-imagegen-status");
            status.setAttribute("role", "status");
            status.setAttribute("aria-live", "polite");
            const spinner = mk("span", "holaf-imagegen-spinner");
            spinner.setAttribute("aria-hidden", "true");
            spinner.hidden = true;
            const statusText = mk("span", "holaf-imagegen-status-text");
            status.appendChild(spinner);
            status.appendChild(statusText);
            root.appendChild(status);
            this._spinnerEl = spinner;
            this._statusTextEl = statusText;

            // ── Erreur ──
            const errorEl = mk("div", "holaf-imagegen-error");
            errorEl.setAttribute("role", "alert");
            errorEl.hidden = true;
            root.appendChild(errorEl);
            this._errorEl = errorEl;

            // ── Résultat ──
            const resultEl = mk("div", "holaf-imagegen-result");
            resultEl.hidden = true;
            const img = document.createElement("img");
            img.className = "holaf-imagegen-image";
            img.setAttribute("data-role", "image");
            img.alt = L.imageAlt;
            img.addEventListener("click", () => this._openResult());
            const captionEl = mk("div", "holaf-imagegen-caption");
            captionEl.hidden = true;
            resultEl.appendChild(img);
            resultEl.appendChild(captionEl);
            if (this._opts.onOpenImage) {
                const open = mk("button", "holaf-imagegen-button", L.open);
                open.type = "button";
                open.setAttribute("data-role", "open");
                open.hidden = true;
                open.addEventListener("click", () => this._openResult());
                resultEl.appendChild(open);
                this._openBtn = open;
                img.classList.add("holaf-imagegen-image--clickable");
            }
            root.appendChild(resultEl);
            this._resultEl = resultEl;
            this._imgEl = img;
            this._captionEl = captionEl;

            if (this._opts.injectStyles) {
                ensureCss(this._opts.nonce);
                this._ownsStyle = true;
                liveInstances += 1;
            }
            if (this._container) this._container.appendChild(root);
        }

        _buildSelect(labelText, role, choices) {
            const field = mk("label", "holaf-imagegen-field");
            const label = mk("span", "holaf-imagegen-label", labelText);
            const select = document.createElement("select");
            select.className = "holaf-imagegen-select";
            select.setAttribute("data-role", role);
            for (const choice of choices) {
                const opt = document.createElement("option");
                opt.value = choice.id;
                opt.textContent = choice.label;
                select.appendChild(opt);
            }
            select.addEventListener("change", () => this._update({ type: role, value: select.value }));
            field.appendChild(label);
            field.appendChild(select);
            if (role === "format") this._formatEl = select;
            else this._workflowEl = select;
            return field;
        }

        // ── Synchronisation DOM ← état ────────────────────────────────────────
        _sync() {
            if (this._destroyed) return;
            const state = this._state;
            const L = this._opts.labels;
            const running = state.status === "running";

            this._root.setAttribute("data-state", state.status);

            if (this._sceneEl.value !== state.scene) this._sceneEl.value = state.scene;
            this._sceneEl.disabled = running;
            if (this._formatEl) {
                if (this._formatEl.value !== state.format) this._formatEl.value = state.format;
                this._formatEl.disabled = running;
            }
            if (this._workflowEl) {
                if (this._workflowEl.value !== state.workflow) this._workflowEl.value = state.workflow;
                this._workflowEl.disabled = running;
            }

            this._generateBtn.textContent = running ? L.running : L.generate;
            this._generateBtn.disabled = !canGenerate(state);
            this._generateBtn.setAttribute("aria-busy", running ? "true" : "false");
            this._cancelBtn.hidden = !running;

            this._spinnerEl.hidden = !running;
            let statusText = "";
            if (running) statusText = L.running;
            else if (state.status === "ready" && state.result) statusText = L.ready;
            this._statusTextEl.textContent = statusText;

            if (state.error) {
                this._errorEl.hidden = false;
                this._errorEl.textContent = state.error.message;
                if (state.error.code) this._errorEl.setAttribute("data-code", state.error.code);
                else this._errorEl.removeAttribute("data-code");
            } else {
                this._errorEl.hidden = true;
                this._errorEl.textContent = "";
                this._errorEl.removeAttribute("data-code");
            }

            const result = state.result;
            if (result) {
                this._resultEl.hidden = false;
                if (this._imgEl.getAttribute("src") !== result.url) this._imgEl.setAttribute("src", result.url);
                this._imgEl.alt = result.caption || L.imageAlt;
                const width = result.width ? String(result.width) : "";
                const height = result.height ? String(result.height) : "";
                if (width) this._imgEl.setAttribute("width", width);
                else this._imgEl.removeAttribute("width");
                if (height) this._imgEl.setAttribute("height", height);
                else this._imgEl.removeAttribute("height");
                if (result.caption) {
                    this._captionEl.hidden = false;
                    this._captionEl.textContent = result.caption;
                } else {
                    this._captionEl.hidden = true;
                    this._captionEl.textContent = "";
                }
                if (this._openBtn) this._openBtn.hidden = false;
            } else {
                this._resultEl.hidden = true;
                this._imgEl.removeAttribute("src");
                this._captionEl.hidden = true;
                this._captionEl.textContent = "";
                if (this._openBtn) this._openBtn.hidden = true;
            }
        }

        // ── Réduction + rendu ─────────────────────────────────────────────────
        _update(action) {
            const next = reduce(this._state, action);
            if (next === this._state) return false;
            this._state = next;
            this._sync();
            return true;
        }

        _emit(name, payload) {
            const list = this._handlers[name];
            if (list) {
                for (const cb of list.slice()) {
                    try {
                        cb(payload, this);
                    } catch (e) {
                        console.error("[HolafImagegen] handler " + name + " :", e);
                    }
                }
            }
        }

        // ── Génération ────────────────────────────────────────────────────────
        _handleGenerate() {
            const request = composeRequest(this._state, this._rawOptionsForCore());
            if (!this._update({ type: "submit" })) return;
            const snapshot = this.getState();
            const payload = { request, state: snapshot };
            if (this._opts.onSubmit) {
                try {
                    this._opts.onSubmit(request, { state: snapshot, instance: this });
                } catch (e) {
                    console.error("[HolafImagegen] onSubmit :", e);
                }
            }
            this._emit("submit", payload);

            this._abortController();
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            this._controller = controller;
            const signal = controller ? controller.signal : null;

            if (!this._opts.onGenerate) return; // l'hôte pilotera via setResult/setError
            let out;
            try {
                out = this._opts.onGenerate(request, { state: snapshot, signal, instance: this });
            } catch (e) {
                this._fail(e);
                return;
            }
            if (out && typeof out.then === "function") {
                out.then(
                    (result) => this._settle(result, signal),
                    (error) => this._fail(error, signal),
                );
            } else if (out === false) {
                // Refus explicite de l'hôte (« je n'ai rien lancé ») : le panneau
                // revient à `idle` — jamais d'état `running` fantôme.
                this._abortController();
                if (this._update({ type: "cancel" })) this._emit("cancel", { state: this.getState() });
            } else if (out !== undefined && out !== null) {
                this._settle(out, signal);
            }
        }

        _settle(result, signal) {
            if (this._destroyed) return;
            if (signal && signal.aborted) return; // résultat périmé (annulé)
            if (!this._update({ type: "success", result })) {
                // Résultat inexploitable : on signale plutôt que de rester bloqué.
                if (this._state.status === "running") this._fail(new Error(this._opts.labels.error), signal);
                return;
            }
            this._emit("ready", { result: this._state.result, state: this.getState() });
        }

        _fail(error, signal) {
            if (this._destroyed) return;
            if (signal && signal.aborted) return;
            if (!this._update({ type: "failure", error, fallback: this._opts.labels.error })) return;
            this._emit("error", { error: this._state.error, state: this.getState() });
        }

        _abortController() {
            if (this._controller) {
                try {
                    this._controller.abort();
                } catch (e) { /* rien : un contrôleur déjà avorté est sans effet */ }
                this._controller = null;
            }
        }

        _handleCancel() {
            if (!this._update({ type: "cancel" })) return;
            this._abortController();
            if (this._opts.onCancel) {
                try {
                    this._opts.onCancel({ state: this.getState(), instance: this });
                } catch (e) {
                    console.error("[HolafImagegen] onCancel :", e);
                }
            }
            this._emit("cancel", { state: this.getState() });
        }

        _openResult() {
            const result = this._state.result;
            if (!result) return;
            this._emit("open", { result });
            if (!this._opts.onOpenImage) return;
            try {
                this._opts.onOpenImage(result, { instance: this });
            } catch (e) {
                console.error("[HolafImagegen] onOpenImage :", e);
            }
        }

        /** Options minimales attendues par le cœur pur (compose). */
        _rawOptionsForCore() {
            return {
                formats: this._opts.formats,
                workflows: this._opts.workflows,
                compose: this._opts.compose,
            };
        }

        // ── API publique ──────────────────────────────────────────────────────
        /** Élément racine du panneau (créé par la brique, retiré par destroy). */
        get el() { return this._root; }

        /** Copie superficielle de l'état courant. */
        getState() {
            const s = this._state;
            return {
                status: s.status,
                scene: s.scene,
                format: s.format,
                workflow: s.workflow,
                result: s.result ? Object.assign({}, s.result) : null,
                error: s.error ? Object.assign({}, s.error) : null,
            };
        }

        /** Remplace (fusion partielle) l'état — échappatoire documentée. */
        setState(patch) {
            if (this._destroyed || !isPlainObject(patch)) return this;
            const cur = this._state;
            const status = patch.status !== undefined && isKnownState(patch.status)
                ? patch.status
                : cur.status;
            const next = {
                status,
                scene: patch.scene !== undefined ? toText(patch.scene) : cur.scene,
                format: patch.format !== undefined ? toText(patch.format) : cur.format,
                workflow: patch.workflow !== undefined ? toText(patch.workflow) : cur.workflow,
                result: patch.result !== undefined ? normalizeResult(patch.result) : cur.result,
                error: patch.error !== undefined ? normalizeError(patch.error, this._opts.labels.error) : cur.error,
            };
            this._state = next;
            this._sync();
            return this;
        }

        setScene(value) { this._update({ type: "scene", value }); return this; }
        setFormat(value) { this._update({ type: "format", value }); return this; }
        setWorkflow(value) { this._update({ type: "workflow", value }); return this; }

        /** Affiche un résultat (passe le panneau en `ready`) — à tout moment. */
        setResult(result) {
            if (this._destroyed) return this;
            const normalized = normalizeResult(result);
            if (!normalized) return this;
            this._abortController();
            this._state = Object.assign({}, this._state, {
                status: "ready",
                error: null,
                result: normalized,
            });
            this._sync();
            return this;
        }

        /** Affiche une erreur (passe le panneau en `error`) — à tout moment. */
        setError(error) {
            if (this._destroyed) return this;
            const normalized = normalizeError(error, this._opts.labels.error);
            if (!normalized) return this;
            this._abortController();
            this._state = Object.assign({}, this._state, {
                status: "error",
                error: normalized,
            });
            this._sync();
            return this;
        }

        /** Annule la génération en cours (abort du signal + retour à `idle`). */
        cancel() {
            if (this._destroyed) return this;
            this._handleCancel();
            return this;
        }

        /** Revient à l'état neutre (garde scène, format et style choisis). */
        reset() {
            if (this._destroyed) return this;
            this._abortController();
            if (this._update({ type: "reset" })) this._emit("reset", { state: this.getState() });
            return this;
        }

        /** Demande composée pour l'état courant (même calcul qu'au clic). */
        getRequest() { return composeRequest(this._state, this._rawOptionsForCore()); }

        focusScene() {
            if (this._destroyed || !this._sceneEl) return this;
            try { this._sceneEl.focus(); } catch (e) { /* focus indisponible */ }
            return this;
        }

        on(evt, cb) {
            if (typeof evt !== "string" || typeof cb !== "function") return this;
            (this._handlers[evt] || (this._handlers[evt] = [])).push(cb);
            return this;
        }

        off(evt, cb) {
            const list = this._handlers[evt];
            if (!list) return this;
            if (!cb) { delete this._handlers[evt]; return this; }
            const idx = list.indexOf(cb);
            if (idx !== -1) list.splice(idx, 1);
            return this;
        }

        destroy() {
            if (this._destroyed) return;
            this._abortController();
            this._destroyed = true;
            this._handlers = Object.create(null);
            const root = this._root;
            if (root && root.parentNode) root.parentNode.removeChild(root);
            if (this._ownsStyle) {
                this._ownsStyle = false;
                liveInstances = Math.max(0, liveInstances - 1);
                if (liveInstances === 0) removeCss();
            }
        }
    }

    function create(container, options) {
        return new ImageGen(container, options);
    }

    return {
        version: VERSION,
        STATES,
        DEFAULT_LABELS,
        create,
        // Cœur PUR (testable sans DOM, réutilisable par un hôte).
        normalizeOptions,
        createState,
        reduce,
        canGenerate,
        composeRequest,
        normalizeResult,
        normalizeError,
        // Mode CSS externe / CSP.
        getCss,
        configure,
        setStyleNonce,
    };
})();

// Exposition globale (scripts classiques de la page).
if (typeof window !== "undefined") {
    window.HolafImagegen = HolafImagegen;
}

// Export ESM (import { HolafImagegen } from "./holaf-imagegen.js").
export { HolafImagegen, VERSION };
