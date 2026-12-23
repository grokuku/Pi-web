/**
 * Contrat de source d'App.tsx pour le canal STATUT « activité par projet »
 * (`project_activity`) — les invariants ne sont pas observables sans monter le
 * composant complet, qui ouvre une WebSocket réelle (même approche que
 * App.channel.test.ts).
 *
 *  1. App écoute `project_activity` et n'écrit QUE l'état d'activité du projet
 *     (serverActive / isStreaming / activity) — jamais le fil de chat ;
 *  2. l'abonnement est libéré au démontage (pas de fuite d'auditeur) ;
 *  3. l'instantané du message `connected` réaligne les projets connus.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

function activityHandlerBody(): string {
  const match = source.match(/on\("project_activity", \(msg: any\) => \{([\s\S]*?)\n    \}\);/);
  if (!match) throw new Error('handler on("project_activity") introuvable dans App.tsx');
  return match[1];
}

describe("App.tsx — canal STATUT project_activity", () => {
  it("s'abonne au canal et valide la frame avant de l'appliquer", () => {
    const body = activityHandlerBody();
    expect(body).toContain("parseProjectActivityEvent(msg)");
    expect(body).toContain("if (!update) return;");
    expect(body).toContain("serverActive: true");
    expect(body).toContain("serverActive: false, isStreaming: false, activity: null");
  });

  it("ne touche JAMAIS au fil de chat (aucun contenu, aucun message)", () => {
    const body = activityHandlerBody();
    expect(body).not.toContain("messages");
    expect(body).not.toContain("pi_history");
    expect(body).not.toContain("message_update");
    expect(body).not.toContain("setMessages");
  });

  it("libère l'abonnement au démontage", () => {
    expect(source).toMatch(/const unsubActivity = on\("project_activity"/);
    expect(source).toMatch(/\n\s+unsubActivity\(\);/);
  });

  it("réaligne l'état d'activité sur l'instantané du message `connected`", () => {
    expect(source).toContain("parseActivitySnapshot(msg.data?.projectActivity)");
  });
});
