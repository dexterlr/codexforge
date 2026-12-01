import "server-only";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { loadCreatorNativeFilesystem, type CreatorNativeRoot } from "../creator/creator-native-filesystem.server";
import { hashJarvisChatCanonicalJson as digest, serializeJarvisChatCanonicalJson as canonical } from "../jarvis-chat/jarvis-chat-crypto";

export type GenerationAdmissionConfig = { policyRoot: string; maximumJobs: number; allowedProjectId: string | null };
export type GenerationAdmissionInput = { projectId: string; jobId: string; proposalDigest: string; promptId: string; at: string };
export type GenerationAdmissionFinish = { projectId: string; jobId: string; promptId: string; claimHash: string };
export type GenerationAdmissionOutcome = "COMPLETED" | "FAILED" | "CANCELLED";
export type GenerationAdmissionClaim<F extends string> = GenerationAdmissionInput & { format: F; policyId: string; sequence: number; nonce: string };

/** The existing native-root immutable-claim algorithm, parameterized only by
 * media identity. This is not engine scheduling: different policies remain
 * separate, and no PID, timeout, retry or automatic owner recovery is added. */
export function createStudioGenerationAdmission<C extends GenerationAdmissionConfig, F extends string>(definition: {
  kind: "image" | "video";
  policyFormat: "studio-image-policy-v1" | "studio-video-policy-v1";
  claimFormat: F;
  terminalFormat: "studio-image-terminal-v1" | "studio-video-terminal-v1";
  maximumJobs: readonly number[];
  policyIdentity: (config: C) => unknown;
  fail: (suffix: string) => never;
}) {
  const { kind, fail } = definition, owner = [`active-${kind}.json`], limit = 16384;
  const data = (value: unknown) => Buffer.from(canonical(value));
  const claimName = (sequence: number) => [`${String(sequence).padStart(3, "0")}-${kind}.json`];
  const temporary = () => `${kind}-${randomBytes(8).toString("hex")}.tmp`;
  function open(config: C, readOnly = false): CreatorNativeRoot {
    const directory = path.resolve(config.policyRoot), volume = path.parse(directory).root;
    if (!/^C:\\$/iu.test(volume) || path.relative(volume, directory).split(path.sep).length < 3) return fail("POLICY_PATH");
    const binding = loadCreatorNativeFilesystem();
    return new binding.Root(path.dirname(path.dirname(directory)), [path.basename(path.dirname(directory)), path.basename(directory)], readOnly ? "existing" : "persistent");
  }
  const optional = (root: CreatorNativeRoot, name: string[]) => {
    try { return root.readFile(name, limit); }
    catch (error) { if ((error as { code?: string }).code === "not_found") return null; throw error; }
  };
  function snapshot(root: CreatorNativeRoot, config: C) {
    const names = root.listDirectory([]);
    if (!definition.maximumJobs.includes(config.maximumJobs)) fail("POLICY_INVALID");
    const claimFiles = new Set(Array.from({ length: config.maximumJobs }, (_, index) => claimName(index + 1)[0]));
    const allowedFiles = new Set([owner[0], "policy.json", ...claimFiles, ...[...claimFiles].map(name => name.replace(`-${kind}.json`, "-terminal.json"))]);
    if (names.length > allowedFiles.size || names.some(name => !allowedFiles.has(name))) fail("POLICY_INVALID");
    const policyId = digest(definition.policyIdentity(config));
    const expected = data({ format: definition.policyFormat, policyId, maximumJobs: config.maximumJobs });
    const saved = optional(root, ["policy.json"]);
    if (saved && !saved.equals(expected)) fail("POLICY_CHANGED");
    if (!saved && names.length) fail("POLICY_INVALID");
    const claims: GenerationAdmissionClaim<F>[] = [];
    for (const name of names.filter(name => claimFiles.has(name)).sort()) {
      const bytes = root.readFile([name], limit), claim = JSON.parse(bytes.toString("utf8")) as GenerationAdmissionClaim<F>;
      if (Object.keys(claim).sort().join() !== "at,format,jobId,nonce,policyId,projectId,promptId,proposalDigest,sequence" || claim.format !== definition.claimFormat || claim.policyId !== policyId || claim.sequence !== claims.length + 1 || claim.sequence > config.maximumJobs || !/^project_[a-z0-9_]{1,120}$/u.test(claim.projectId) || !/^job_[a-z0-9_]{1,120}$/u.test(claim.jobId) || !/^[a-f0-9]{64}$/u.test(claim.proposalDigest) || !/^[a-f0-9-]{36}$/u.test(claim.promptId) || !/^[a-f0-9]{48}$/u.test(claim.nonce) || !Number.isFinite(Date.parse(claim.at)) || !data(claim).equals(bytes)) fail("POLICY_INVALID");
      claims.push(claim);
    }
    const active = optional(root, owner);
    for (const claim of claims) {
      const terminal = optional(root, [`${String(claim.sequence).padStart(3, "0")}-terminal.json`]);
      if (terminal) {
        const value = JSON.parse(terminal.toString("utf8"));
        if (Object.keys(value).sort().join() !== "claimHash,format,outcome" || value.format !== definition.terminalFormat || value.claimHash !== digest(claim) || !["COMPLETED", "FAILED", "CANCELLED"].includes(value.outcome) || !data(value).equals(terminal)) fail("POLICY_INVALID");
      } else if (claim.sequence !== claims.length || !active || !active.equals(data(claim))) fail("POLICY_UNCERTAIN");
    }
    if (active && (!claims.length || !active.equals(data(claims.at(-1))))) fail("POLICY_UNCERTAIN");
    if (names.filter(name => /-terminal\.json$/u.test(name)).some(name => Number(name.slice(0, 3)) > claims.length)) fail("POLICY_INVALID");
    return { claims, active, policyId, expected, saved };
  }
  return {
    status(config: C) {
      const root = open(config, true);
      try { const state = snapshot(root, config); return { used: state.claims.length, remaining: config.maximumJobs - state.claims.length, busy: state.active !== null }; }
      finally { root.close(); }
    },
    /** A claim is retained for every admitted attempt, even if dispatch fails. */
    acquire(config: C, input: GenerationAdmissionInput): GenerationAdmissionClaim<F> {
      const root = open(config);
      try {
        const state = snapshot(root, config);
        if (state.active) fail("ONE_JOB_IN_FLIGHT");
        if (state.claims.length >= config.maximumJobs) fail("BUDGET_EXHAUSTED");
        if (config.allowedProjectId !== null && config.allowedProjectId !== input.projectId) fail("PROJECT_NOT_ALLOWED");
        if (!state.saved) root.writeAtomicExclusive(["policy.json"], temporary(), state.expected);
        const claim: GenerationAdmissionClaim<F> = { format: definition.claimFormat, policyId: state.policyId, sequence: state.claims.length + 1, ...input, nonce: randomBytes(24).toString("hex") }, bytes = data(claim);
        root.writeAtomicExclusive(owner, temporary(), bytes);
        root.writeAtomicExclusive(claimName(claim.sequence), temporary(), bytes, owner, bytes);
        return claim;
      } finally { root.close(); }
    },
    finish(config: C, input: GenerationAdmissionFinish, outcome: GenerationAdmissionOutcome) {
      const root = open(config);
      try {
        const state = snapshot(root, config), claim = state.claims.find(value => value.projectId === input.projectId && value.jobId === input.jobId && value.promptId === input.promptId && digest(value) === input.claimHash);
        if (!claim) return fail("CLAIM_BINDING");
        const bytes = data(claim), terminal = [`${String(claim.sequence).padStart(3, "0")}-terminal.json`], value = data({ format: definition.terminalFormat, claimHash: input.claimHash, outcome });
        const previous = optional(root, terminal);
        if (previous && !previous.equals(value)) fail("TERMINAL_CONFLICT");
        if (!previous) root.writeAtomicExclusive(terminal, temporary(), value, owner, bytes);
        if (state.active) {
          if (state.active.equals(bytes)) root.compareDeleteExact(owner, bytes);
          else if (!previous) fail("OWNER_CHANGED");
        }
      } finally { root.close(); }
    },
  };
}
