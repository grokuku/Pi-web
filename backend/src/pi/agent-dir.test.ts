/**
 * ④ Alignement sur le résolveur du SDK : `PI_CODING_AGENT_DIR` sinon `~/.pi/agent`.
 *
 * Défaut d'origine : Pi-Web écrivait/ lisait `models.json` (sync-providers.ts) et
 * le répertoire d'agent (session.ts) en dur dans `os.homedir()/.pi/agent`, alors
 * que le SDK lit `process.env.PI_CODING_AGENT_DIR ?? homedir()/.pi/agent`. Quand
 * la variable est définie, les deux chemins DIVERGENT : `models.json` écrit par
 * Pi-Web n'est jamais lu par le SDK (→ « No API key for provider_x/model »).
 *
 * La preuve est directe : on compare avec `getAgentDir()`/`getModelsPath()` du
 * SDK lui-même, dans les deux configurations.
 */
import { afterEach, describe, expect, it } from "vitest";
import path from "path";
import { readFileSync } from "fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getModelsJsonPath, getPiAgentDir } from "./agent-dir.js";

const SAVED = process.env.PI_CODING_AGENT_DIR;

afterEach(() => {
  if (SAVED === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = SAVED;
});

describe("④ résolveur du répertoire d'agent — identique à celui du SDK", () => {
  it("sans PI_CODING_AGENT_DIR : ~/.pi/agent, exactement comme le SDK", () => {
    delete process.env.PI_CODING_AGENT_DIR;

    expect(getPiAgentDir()).toBe(getAgentDir());
    // Le SDK calcule `getModelsPath()` = join(getAgentDir(), "models.json").
    expect(getModelsJsonPath()).toBe(path.join(getAgentDir(), "models.json"));
  });

  it("PI_CODING_AGENT_DIR défini : Pi-Web et le SDK pointent le MÊME fichier", () => {
    const dir = path.join("/tmp", "pi-agent-dir-test");
    process.env.PI_CODING_AGENT_DIR = dir;

    expect(getPiAgentDir()).toBe(dir);
    expect(getModelsJsonPath()).toBe(path.join(dir, "models.json"));
    // LE point du correctif : l'écriture (sync-providers) et la lecture (SDK)
    // convergent.
    // Le SDK calcule `getModelsPath()` = join(getAgentDir(), "models.json").
    expect(getModelsJsonPath()).toBe(path.join(getAgentDir(), "models.json"));
    expect(getPiAgentDir()).toBe(getAgentDir());
  });

  it("`~` est étendu comme le fait le SDK", () => {
    process.env.PI_CODING_AGENT_DIR = "~/.pi/agent-perso";

    expect(getPiAgentDir()).toBe(getAgentDir());
  });
});

describe("④ aucun chemin d'agent recopié en dur dans les deux appelants", () => {
  const src = (name: string) => readFileSync(new URL(name, import.meta.url), "utf-8");

  it("sync-providers.ts passe par getModelsJsonPath()", () => {
    const code = src("./sync-providers.ts");
    expect(code).toContain("getModelsJsonPath()");
    expect(code).not.toContain('".pi", "agent"');
  });

  it("session.ts passe par getPiAgentDir()", () => {
    const code = src("./session.ts");
    expect(code).toContain("getPiAgentDir()");
    expect(code).not.toContain('const PI_AGENT_DIR = path.join(os.homedir(), ".pi", "agent")');
  });
});
