/**
 * ③ projectId OBLIGATOIRE : plus de repli silencieux (incident 2026-12-21).
 *
 * Quatre replis faisaient deviner le projet, avec pour effet de router / écrire
 * des données dans un AUTRE projet que celui visé :
 *   a. `resolveProjectIdByCwd` prenait le PREMIER projet du cwd ;
 *   b. `getCurrentSession()` renvoyait la PREMIÈRE session du registre quand le
 *      projectId manquait (utilisé par `getSessionInfo`);
 *   c. côté WS, `ws.projectId` était COLLANT (dernier projet vu sur le socket) ;
 *   d. l'extension harness-orchestrator retombait sur le NOM DE DOSSIER.
 *
 * Ces tests verrouillent le remplacement : un projectId non résolu ne devine
 * JAMAIS — il échoue explicitement (null + erreur tracée / refus WS) ou ne
 * touche à rien.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as session from "./session.js";
import {
  getSessionInfo,
  pickUniqueProjectId,
  resolveProjectIdByCwd,
  __setSessionStateForTests,
} from "./session.js";

const BACKEND_INDEX_SOURCE = readFileSync(
  fileURLToPath(new URL("../index.ts", import.meta.url)),
  "utf8",
);
const EXTENSION_SOURCE = readFileSync(
  fileURLToPath(new URL("../../../extensions/harness-orchestrator/index.ts", import.meta.url)),
  "utf8",
);

afterEach(() => {
  __setSessionStateForTests("pid-a", null);
  __setSessionStateForTests("pid-b", null);
  vi.restoreAllMocks();
});

describe("③a resolveProjectIdByCwd — cwd ambigu ⇒ refus explicite", () => {
  it("un seul candidat ⇒ cet id (cas normal)", () => {
    expect(pickUniqueProjectId(["pid-a"], "/projects/x")).toBe("pid-a");
  });

  it("ZÉRO candidat ⇒ null, sans erreur", () => {
    expect(pickUniqueProjectId([], "/projects/x")).toBeNull();
  });

  it("PLUSIEURS projets sur le même cwd ⇒ null + erreur explicite (jamais « le premier »)", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(pickUniqueProjectId(["pid-a", "pid-b"], "/projects/x")).toBeNull();
    const logged = err.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("/projects/x");
    expect(logged).toContain("pid-a");
    expect(logged).toContain("pid-b");
  });

  it("deux sessions en mémoire sur le MÊME cwd ⇒ resolveProjectIdByCwd renvoie null (aucun choix arbitraire)", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // Deux sessions (même cwd) : l'ancien code renvoyait silencieusement la
    // première de la Map.
    __setSessionStateForTests("pid-a", { projectId: "pid-a", cwd: "/projects/twin" } as any);
    __setSessionStateForTests("pid-b", { projectId: "pid-b", cwd: "/projects/twin" } as any);
    expect(resolveProjectIdByCwd("/projects/twin")).toBeNull();
    expect(err).toHaveBeenCalled();
  });

  it("un seul candidat en mémoire ⇒ son id (comportement normal préservé)", () => {
    __setSessionStateForTests("pid-a", { projectId: "pid-a", cwd: "/projects/solo" } as any);
    expect(resolveProjectIdByCwd("/projects/solo")).toBe("pid-a");
    // Le pont global reste la même fonction (contrat des extensions).
    expect((globalThis as any).__piWebResolveProjectIdByCwd__).toBe(resolveProjectIdByCwd);
  });
});

describe("③b getSessionInfo — projectId obligatoire (plus de « première session »)", () => {
  it("sans projectId ⇒ null (l'état d'un AUTRE projet n'est jamais renvoyé)", () => {
    // Une session bien vivante dans le registre : l'ancien repli
    // getCurrentSession() l'aurait retournée à qui ne nommait aucun projet.
    __setSessionStateForTests("pid-a", { projectId: "pid-a", cwd: "/projects/a", session: { model: {} } } as any);
    expect((getSessionInfo as any)("")).toBeNull();
    expect((getSessionInfo as any)(undefined)).toBeNull();
  });

  it("getCurrentSession (repli « première session ») n'existe plus", () => {
    expect((session as any).getCurrentSession).toBeUndefined();
  });
});

describe("③c WebSocket — plus de projectId collant (dernier projet vu)", () => {
  it("le projectId n'est plus mémorisé sur le socket pour router les messages suivants", () => {
    // Ancien code : `if (msg.projectId) ws.projectId = msg.projectId;` puis
    // `const projectId = msg.projectId || ws.projectId || ""`.
    expect(BACKEND_INDEX_SOURCE).not.toContain("msg.projectId || ws.projectId");
    expect(BACKEND_INDEX_SOURCE).not.toContain("if (msg.projectId) ws.projectId = msg.projectId;");
    expect(BACKEND_INDEX_SOURCE).toContain("typeof msg?.projectId === \"string\" ? msg.projectId : \"\"");
  });

  it("chaque famille de messages de projet passe par requireProjectId (refus explicite)", () => {
    expect(BACKEND_INDEX_SOURCE).toContain("function requireProjectId(): string | null");
    expect(BACKEND_INDEX_SOURCE).toContain("code: \"PROJECT_ID_REQUIRED\"");
    // Les messages qui décidaient auparavant sur `msg.projectId || projectId`.
    for (const marker of [
      "case \"pi_start\": {\n      const pid = requireProjectId();",
      "case \"pi_prompt\": {\n      const pid = requireProjectId();",
      "case \"pi_abort\": {\n      const pid = requireProjectId();",
      "case \"pi_steer\": {\n      const pid = requireProjectId();",
      "case \"mode_switch\": {\n      const pid = requireProjectId();",
      "case \"pi_history_page\": {\n      const pid = requireProjectId();",
      "case \"terminal_input\": {\n      const pid = requireProjectId();",
      "case \"design_send_to_chat\": {\n      const pid = requireProjectId();",
    ]) {
      expect(BACKEND_INDEX_SOURCE, `garde manquante : ${marker.split(": {")[0]}`).toContain(marker);
    }
    // Les cas qui lisent `projectId` directement (variable de portée fonction)
    // sont gardés eux aussi.
    expect(BACKEND_INDEX_SOURCE).toContain("case \"pi_history_request\": {\n      if (!requireProjectId()) break;");
    expect(BACKEND_INDEX_SOURCE).toContain("case \"pi_list_sessions\": {\n      if (!requireProjectId()) break;");
  });
});

describe("③d extension harness-orchestrator — plus de repli sur le nom de dossier", () => {
  it("le basename du cwd n'est plus utilisé comme projectId", () => {
    // Ancien : `const fallback = cwd.split("/").pop() || "";` ... `return fallback;`
    expect(EXTENSION_SOURCE).not.toContain("const fallback = cwd.split(\"/\").pop()");
    expect(EXTENSION_SOURCE).not.toContain("return fallback;");
  });

  it("resolveProjectId retourne null (refus explicite) et le DIT", () => {
    expect(EXTENSION_SOURCE).toContain("async function resolveProjectId(cwd: string): Promise<string | null>");
    expect(EXTENSION_SOURCE).toContain("aucun repli sur le nom de dossier");
    // Un cwd ambigu (plusieurs projets) n'est jamais tranché au hasard.
    expect(EXTENSION_SOURCE).toContain("cwd ambigu");
  });

  it("les outils du carnet refusent explicitement au lieu d'écrire sous un id inventé", () => {
    expect(EXTENSION_SOURCE).toContain("Note refusée : projectId introuvable");
    expect(EXTENSION_SOURCE).toContain("Lecture refusée : projectId introuvable");
  });
});
