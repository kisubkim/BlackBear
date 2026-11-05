// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import {
  AdminPolicyV1Schema,
  UserConfigSchema,
  endpointMatches,
  evaluateEndpoint,
  evaluateToolPermission,
  hostIsDenied,
  isModelAllowed,
  modelProfileFor,
  selectableModes,
  parseEndpoint,
  resolvePolicy,
  convertV1,
  convertV2,
} from '@blackbear/policy';
import type {
  AdminPolicy,
  AdminPolicyV1,
  EffectivePolicy,
  NormalizedEndpoint,
} from '@blackbear/policy';

/**
 * Property tests (seeded, reproducible): ROADMAP Phase 2 requires that
 * converting a v1 admin policy to v2 never allows anything v1 did not, and
 * that user settings only ever narrow the result.
 */

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOSTS = ['10.0.0.5', '10.0.0.6', 'llm.corp.local', 'api.openai.com', '127.0.0.1'];
const MODELS = ['qwen', 'llama', 'mistral'];
const TOOLS = ['current_time', 'read_file', 'other_tool'];

class Gen {
  constructor(private readonly rnd: () => number) {}
  int(max: number): number {
    return Math.floor(this.rnd() * max);
  }
  bool(p = 0.5): boolean {
    return this.rnd() < p;
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(list.length)] as T;
  }
  subset<T>(list: readonly T[]): T[] {
    return list.filter(() => this.bool());
  }
  url(): string {
    if (this.bool(0.05))
      return this.pick(['not a url', 'ftp://10.0.0.5/v1', 'http://u:p@10.0.0.5/v1']);
    const scheme = this.pick(['http', 'https']);
    const port = this.pick(['', ':8000', ':443']);
    const path = this.pick(['', '/v1', '/v1/chat', '/v2']);
    return `${scheme}://${this.pick(HOSTS)}${port}${path}`;
  }
  v1Policy(): AdminPolicyV1 {
    return AdminPolicyV1Schema.parse({
      schemaVersion: 1,
      network: {
        allowedEndpoints: Array.from({ length: this.int(4) }, () => ({ url: this.url() })),
        deniedHosts: this.subset([...HOSTS, 'corp.local']),
        requireTls: this.bool(0.3),
      },
      models: this.bool() ? {} : { allowed: this.subset(MODELS) },
      tools: { allowed: this.subset(TOOLS) },
      agent: { maxIterations: 1 + this.int(50) },
    });
  }
  userConfig(): unknown {
    return {
      agent: { maxIterations: 1 + this.int(50) },
      restrictions: {
        ...(this.bool()
          ? { allowedEndpoints: Array.from({ length: this.int(3) }, () => this.url()) }
          : {}),
        disabledTools: this.subset(TOOLS),
      },
    };
  }
}

/** Phase 1 semantics of a v1 policy, written independently of the v2 resolver. */
const v1Reference = {
  endpoint(v1: AdminPolicyV1, url: string): boolean {
    const parsed = parseEndpoint(url);
    if (!parsed.ok) return false;
    const e = parsed.endpoint;
    if (hostIsDenied(e.host, v1.network.deniedHosts)) return false;
    if (v1.network.requireTls && e.scheme !== 'https') return false;
    const rules = v1.network.allowedEndpoints
      .map((r) => parseEndpoint(r.url))
      .flatMap((r) => (r.ok ? [r.endpoint] : []))
      .filter((r: NormalizedEndpoint) => !hostIsDenied(r.host, v1.network.deniedHosts));
    return rules.some((r) => endpointMatches(e, r));
  },
  model(v1: AdminPolicyV1, model: string): boolean {
    return v1.models.allowed === undefined || v1.models.allowed.includes(model);
  },
  tool(v1: AdminPolicyV1, tool: string): boolean {
    return v1.tools.allowed.includes(tool);
  },
};

function effective(admin: AdminPolicy, user: unknown): EffectivePolicy {
  return resolvePolicy({
    admin: { source: { status: 'loaded', path: 'a.json', schemaVersion: 1 }, policy: admin },
    user: { source: { status: 'loaded', path: 'u.json' }, config: UserConfigSchema.parse(user) },
  });
}

/** Can `model` use read-category `tool` in any mode it is offered? */
function toolUsable(policy: EffectivePolicy, model: string, tool: string): boolean {
  const profile = modelProfileFor(model, policy);
  if (!profile) return false;
  const subject = {
    name: tool,
    trust: 'builtin' as const,
    category: 'read' as const,
    capabilities: [],
  };
  return selectableModes(policy.modes, profile.maxMode).some(
    (mode) => evaluateToolPermission(subject, policy, { profile, mode }).allowed,
  );
}

const RUNS = 400;
const QUERIES = 25;

describe('v1 → v2 conversion (property)', () => {
  it('never allows an endpoint, model, tool or iteration count that v1 did not', () => {
    const g = new Gen(mulberry32(20261023));
    for (let run = 0; run < RUNS; run++) {
      const v1 = g.v1Policy();
      const v2 = effective(convertV2(convertV1(v1)), {});
      for (let q = 0; q < QUERIES; q++) {
        const url = g.url();
        if (evaluateEndpoint(url, v2.network).allowed) {
          expect(v1Reference.endpoint(v1, url), `run ${run}: ${url}`).toBe(true);
        }
        const model = g.pick(MODELS);
        if (isModelAllowed(model, v2)) expect(v1Reference.model(v1, model)).toBe(true);
        const tool = g.pick(TOOLS);
        if (toolUsable(v2, model, tool)) {
          expect(v1Reference.model(v1, model) && v1Reference.tool(v1, tool)).toBe(true);
        }
        const profile = modelProfileFor(model, v2);
        if (profile) {
          // null = not counted; a v1 limit is kept (never widened).
          expect(profile.maxIterations ?? Infinity).toBeLessThanOrEqual(
            v1.agent.maxIterations ?? Infinity,
          );
          expect(profile.maxMode).toBe('plan');
          expect(v2.approval.write).toBe('deny');
        }
      }
    }
  });

  it('preserves v1 permissions exactly when nothing narrows them', () => {
    // The conversion is not just safe but lossless for endpoints and models.
    const g = new Gen(mulberry32(7));
    for (let run = 0; run < RUNS; run++) {
      const v1 = g.v1Policy();
      const v2 = effective(convertV2(convertV1(v1)), {});
      for (let q = 0; q < QUERIES; q++) {
        const url = g.url();
        expect(evaluateEndpoint(url, v2.network).allowed).toBe(v1Reference.endpoint(v1, url));
        const model = g.pick(MODELS);
        expect(isModelAllowed(model, v2)).toBe(v1Reference.model(v1, model));
      }
    }
  });
});

describe('user settings only narrow (property)', () => {
  it('a user config never adds endpoints, tools or iterations', () => {
    const g = new Gen(mulberry32(42));
    for (let run = 0; run < RUNS; run++) {
      const admin = convertV2(convertV1(g.v1Policy()));
      // Baseline = the most permissive user config (no limit of its own): only the admin applies.
      const base = effective(admin, {});
      const narrowed = effective(admin, g.userConfig());
      for (let q = 0; q < QUERIES; q++) {
        const url = g.url();
        if (evaluateEndpoint(url, narrowed.network).allowed) {
          expect(evaluateEndpoint(url, base.network).allowed).toBe(true);
        }
        const model = g.pick(MODELS);
        const tool = g.pick(TOOLS);
        if (toolUsable(narrowed, model, tool)) expect(toolUsable(base, model, tool)).toBe(true);
      }
      // null = no limit, the widest.
      expect(narrowed.agent.maxIterations ?? Infinity).toBeLessThanOrEqual(
        base.agent.maxIterations ?? Infinity,
      );
    }
  });
});
