/**
 * Tests du LOT 2 : correspondance `clientMsgId` (navigateur) → entrée de session.
 *
 * Ce que l'on prouve ici (le handler WebSocket `pi_prompt` d'index.ts n'est pas
 * importable en test — il démarre Express/WS) :
 *  1. un identifiant ARMÉ avant `prompt()` est associé à l'entrée `user` créée
 *     par le SDK au `message_end`, puis PERSISTÉ (survit à un rechargement) ;
 *  2. `pi_history` (buildFullUiHistory + resolver) renvoie ce `clientMsgId` sur
 *     le message user correspondant ;
 *  3. sans identifiant (client plus ancien), AUCUNE correspondance n'est créée
 *     et `pi_history` reste strictement identique à avant le lot 2 ;
 *  4. deux envois rapprochés ne se mélangent pas (FIFO), un armement non
 *     consommé est libéré (échec d'envoi) ou expire ;
 *  5. l'identifiant reçu du réseau est VALIDÉ (aucune valeur arbitraire).
 *
 * Les tests écrivent dans un fichier TEMPORAIRE (jamais le `.data` réel).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  __resetClientMsgMapForTests,
  armClientMsgId,
  consumePendingClientMsg,
  getClientMsgIdForEntry,
  pendingClientMsgCount,
  recordClientMsgMapping,
  releaseClientMsgId,
  sanitizeClientMsgId,
  resolveEntryIdForUserMessage,
  withClientMsgId,
  CLIENT_MSG_MAP_MAX_RECORDS,
  PENDING_CLIENT_MSG_TTL_MS,
} from "./client-msg-map.js";
import { buildFullUiHistory } from "./ui-history.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const PROJECT = "p1";

let dir = "";
let mapFile = "";

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pi-client-msg-"));
  mapFile = path.join(dir, "pi-client-msg-ids.json");
  __resetClientMsgMapForTests(mapFile);
});

afterEach(() => {
  __resetClientMsgMapForTests();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
});

/** Entrée de session factice telle que la produit SessionManager.appendMessage. */
function makeEntry(id: string, message: any) {
  return { type: "message", id, parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message };
}

/** Session factice : `getEntries()` = ordre chronologique du fichier. */
function makeSession(entries: any[]) {
  return { sessionManager: { getEntries: () => entries } };
}

/** Journal sur disque : une paire par ligne. */
function readRecords(): any[] {
  return readFileSync(mapFile, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function userMessage(content: string, timestamp = 1) {
  return { role: "user", content, timestamp };
}

describe("client-msg-map — association clientMsgId → entrée de session", () => {
  it("associe l'identifiant ARMÉ à l'entrée user créée par le SDK et PERSISTE la correspondance", () => {
    const msg = userMessage("bonjour");
    const session = makeSession([makeEntry("e1", msg)]);

    // 1) pi_prompt a armé l'identifiant avant session.prompt()
    armClientMsgId(PROJECT, "uuid-1");
    expect(pendingClientMsgCount(PROJECT)).toBe(1);

    // 2) message_end du SDK : l'entrée vient d'être écrite
    const consumed = consumePendingClientMsg(PROJECT, session, msg);
    expect(consumed).toBe("uuid-1");
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBe("uuid-1");
    expect(pendingClientMsgCount(PROJECT)).toBe(0);

    // 3) la correspondance est sur DISQUE (journal JSONL, survit à un redémarrage)
    expect(existsSync(mapFile)).toBe(true);
    expect(readRecords()).toEqual([
      { p: PROJECT, c: "uuid-1", e: "e1", t: expect.any(Number) },
    ]);

    // 4) un NOUVEAU processus relit le fichier et retrouve la correspondance
    __resetClientMsgMapForTests(mapFile);
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBe("uuid-1");
  });

  it("pi_history (buildFullUiHistory + resolver) renvoie le clientMsgId sur le message user", () => {
    const msg = userMessage("question");
    const session = makeSession([
      { type: "message", id: "e1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: msg },
      { type: "message", id: "e2", parentId: "e1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "réponse" }] } },
    ]);
    armClientMsgId(PROJECT, "uuid-42");
    consumePendingClientMsg(PROJECT, session, msg);

    const ui = buildFullUiHistory(session, undefined, (entryId) => getClientMsgIdForEntry(PROJECT, entryId));
    expect(ui[0]).toMatchObject({ id: "e1", role: "user", content: "question", clientMsgId: "uuid-42" });
    // Les messages non-user ne portent jamais ce champ.
    expect(ui[1].clientMsgId).toBeUndefined();
  });

  it("RÉTROCOMPATIBILITÉ : sans clientMsgId (pi_prompt ancien), pi_history est inchangé", () => {
    const msg = userMessage("question");
    const session = makeSession([
      { type: "message", id: "e1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: msg },
    ]);

    // Aucun armement : le message_end ne crée AUCUNE correspondance.
    expect(consumePendingClientMsg(PROJECT, session, msg)).toBeUndefined();
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBeUndefined();
    // Aucun fichier de correspondance n'est créé par une simple lecture.
    expect(existsSync(mapFile)).toBe(false);

    const ui = buildFullUiHistory(session, undefined, (entryId) => getClientMsgIdForEntry(PROJECT, entryId));
    // Sérialisation STRICTEMENT identique à l'ancien format : pas de clé en trop.
    expect(ui).toEqual([
      { id: "e1", role: "user", content: "question", timestamp: "2026-01-01T00:00:01.000Z" },
    ]);
    expect("clientMsgId" in ui[0]).toBe(false);
  });

  it("deux envois rapprochés gardent leur ordre (FIFO, aucun mélange)", () => {
    const m1 = userMessage("même texte", 1);
    const m2 = userMessage("même texte", 2);
    const session = makeSession([makeEntry("e1", m1), makeEntry("e2", m2)]);

    armClientMsgId(PROJECT, "uuid-a");
    armClientMsgId(PROJECT, "uuid-b");

    expect(consumePendingClientMsg(PROJECT, session, m1)).toBe("uuid-a");
    expect(consumePendingClientMsg(PROJECT, session, m2)).toBe("uuid-b");
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBe("uuid-a");
    expect(getClientMsgIdForEntry(PROJECT, "e2")).toBe("uuid-b");
  });

  it("un armement non consommé est libéré (envoi en échec) ou EXPIRE", () => {
    const msg = userMessage("jamais commité");
    const session = makeSession([makeEntry("e1", msg)]);

    // libération explicite (finally d'un prompt rejeté)
    armClientMsgId(PROJECT, "uuid-x");
    releaseClientMsgId(PROJECT, "uuid-x");
    expect(pendingClientMsgCount(PROJECT)).toBe(0);
    expect(consumePendingClientMsg(PROJECT, session, msg)).toBeUndefined();

    // expiration : un armement trop vieux n'est plus attribuable
    const old = Date.now() - PENDING_CLIENT_MSG_TTL_MS - 1;
    armClientMsgId(PROJECT, "uuid-y", { now: old });
    expect(consumePendingClientMsg(PROJECT, session, msg)).toBeUndefined();
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBeUndefined();
  });

  it("withClientMsgId arme, laisse l'association survivre à l'appel, et libère en cas d'échec", async () => {
    const msg = userMessage("ok");
    const session = makeSession([makeEntry("e1", msg)]);

    await withClientMsgId(PROJECT, "uuid-ok", async () => {
      // Le SDK persiste le message PENDANT prompt() : on simule ce message_end.
      consumePendingClientMsg(PROJECT, session, msg);
    });
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBe("uuid-ok");

    await withClientMsgId(PROJECT, "uuid-ko", async () => {
      throw new Error("rejet du prompt");
    }).catch(() => {});
    expect(pendingClientMsgCount(PROJECT)).toBe(0); // rien d'armé ne fuit
  });

  it("repli : si l'identité de l'objet message est perdue, le dernier message user non associé est utilisé", () => {
    const stored = userMessage("copie", 5);
    const session = makeSession([makeEntry("e9", stored)]);
    armClientMsgId(PROJECT, "uuid-copy");
    // Objet DIFFÉRENT (le SDK aurait cloné le message) : repli sur l'entrée user.
    expect(consumePendingClientMsg(PROJECT, session, userMessage("copie", 5))).toBe("uuid-copy");
    expect(getClientMsgIdForEntry(PROJECT, "e9")).toBe("uuid-copy");
  });

  it("resolveEntryIdForUserMessage ne renvoie rien sans sessionManager exploitable", () => {
    expect(resolveEntryIdForUserMessage(PROJECT, undefined, userMessage("x"))).toBeUndefined();
    expect(resolveEntryIdForUserMessage(PROJECT, { sessionManager: {} }, userMessage("x"))).toBeUndefined();
  });

  it("le fichier de correspondance est borné (les plus récentes gagnent)", () => {
    for (let i = 0; i < CLIENT_MSG_MAP_MAX_RECORDS + 25; i++) {
      recordClientMsgMapping(PROJECT, `uuid-${i}`, `e-${i}`, 1000 + i);
    }
    expect(readRecords().length).toBe(CLIENT_MSG_MAP_MAX_RECORDS);
    // La plus ancienne est sortie, la plus récente est là.
    expect(getClientMsgIdForEntry(PROJECT, "e-0")).toBeUndefined();
    expect(getClientMsgIdForEntry(PROJECT, `e-${CLIENT_MSG_MAP_MAX_RECORDS + 24}`)).toBe(
      `uuid-${CLIENT_MSG_MAP_MAX_RECORDS + 24}`,
    );
  });

  it("un fichier illisible n'est jamais bloquant (correspondance repartie à vide)", () => {
    writeFileSync(mapFile, "{ pas du json", "utf8");
    expect(getClientMsgIdForEntry(PROJECT, "e1")).toBeUndefined();
  });
});

// ── Preuve avec le VRAI écrivain du SDK (aucun appel LLM) ──────────────────
// `SessionManager.appendMessage` est exactement ce que le SDK appelle à
// `message_end` (dist/core/agent-session.js:767). On reproduit ce point précis
// avec un SessionManager réel, dans un dossier de session TEMPORAIRE (jamais
// /root/.pi/agent/sessions) : l'association doit tenir sur les vrais entrées.
describe("client-msg-map — association sur un SessionManager réel du SDK", () => {
  it("retrouve l'id d'entrée écrit par le SDK puis le renvoie dans pi_history", () => {
    const sessionDir = path.join(dir, "sessions");
    const sm = SessionManager.create(dir, sessionDir);
    const userMsg = userMessage("question réelle", Date.now());
    const entryId = sm.appendMessage(userMsg as any);
    expect(typeof entryId).toBe("string");
    expect(entryId).not.toBe("");

    // Ce que fait session.ts au message_end (sessionManager déjà à jour).
    const session = { sessionManager: sm };
    armClientMsgId(PROJECT, "uuid-real");
    expect(consumePendingClientMsg(PROJECT, session, userMsg)).toBe("uuid-real");

    // Le resolver retrouve la correspondance pour l'id d'entrée RÉEL.
    expect(getClientMsgIdForEntry(PROJECT, entryId)).toBe("uuid-real");

    // …et pi_history la porte sur le message user.
    const ui = buildFullUiHistory(session, undefined, (id) => getClientMsgIdForEntry(PROJECT, id));
    const userUi = ui.find((m) => m.role === "user");
    expect(userUi).toMatchObject({ id: entryId, clientMsgId: "uuid-real", content: "question réelle" });

    // Le fichier de session du SDK n'a PAS été modifié par nos écritures : la
    // seule ligne ajoutée est celle du SDK (le message), aucun champ client.
    const sessionFile = sm.getSessionFile();
    if (sessionFile && existsSync(sessionFile)) {
      expect(readFileSync(sessionFile, "utf8")).not.toContain("uuid-real");
    }
  });
});

describe("client-msg-map — validation de l'identifiant reçu du réseau", () => {
  it("accepte un UUID et le repli base36, refuse le reste", () => {
    expect(sanitizeClientMsgId("3f2a1c4e-9b1d-4a2f-8c3d-0e5f6a7b8c9d")).toBe(
      "3f2a1c4e-9b1d-4a2f-8c3d-0e5f6a7b8c9d",
    );
    expect(sanitizeClientMsgId("m-lx8f2k-9a1b2c3d")).toBe("m-lx8f2k-9a1b2c3d");
    expect(sanitizeClientMsgId("")).toBeUndefined();
    expect(sanitizeClientMsgId("   ")).toBeUndefined();
    expect(sanitizeClientMsgId(undefined)).toBeUndefined();
    expect(sanitizeClientMsgId(42)).toBeUndefined();
    expect(sanitizeClientMsgId("a".repeat(129))).toBeUndefined();
    // Aucun caractère permettant d'injecter quoi que ce soit dans le fichier.
    expect(sanitizeClientMsgId("id\n{\"p\":\"x\"}")).toBeUndefined();
    expect(sanitizeClientMsgId("id with space")).toBeUndefined();
  });
});
