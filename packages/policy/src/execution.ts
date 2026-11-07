// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import type { PolicyNote } from './policy.js';

/**
 * Command execution (ADR 0006). Off unless the admin policy turns it on. Where
 * commands run is an option: isolated inside WSL or Linux with bubblewrap (L2),
 * AppContainer (planned), or directly on the machine without isolation (L0,
 * only when the admin lists "none").
 */

export const ISOLATIONS = ['wsl', 'linux', 'appcontainer', 'none'] as const;
export type Isolation = (typeof ISOLATIONS)[number];

export const ISOLATION_LEVEL: Record<Isolation, 'L0' | 'L2'> = {
  wsl: 'L2',
  linux: 'L2',
  appcontainer: 'L2',
  none: 'L0',
};

export const ISOLATION_LABEL: Record<Isolation, string> = {
  wsl: 'WSL 격리',
  linux: 'Linux 격리',
  appcontainer: 'AppContainer 격리',
  none: '격리 없음',
};

/** Isolations this build can run on a platform. */
export function isolationsFor(platform: NodeJS.Platform): Isolation[] {
  if (platform === 'win32') return ['wsl', 'appcontainer', 'none'];
  if (platform === 'linux') return ['linux', 'none'];
  return ['none'];
}

/** What the isolated command can see and change. */
export interface SandboxScope {
  /** Workspace-relative folders the command may write ("." = the whole workspace). */
  writable: readonly string[];
  /** Whether `.git` is writable (read-only otherwise, so hooks and config cannot be planted). */
  gitWritable: boolean;
  /** Whether the real home folder is visible (an empty one otherwise). */
  showHome: boolean;
  /**
   * Folders outside the workspace an AppContainer may read and run from
   * (tool folders such as Node or Python). Set by the admin only.
   */
  readable: readonly string[];
}

export interface ToolNetworkRule {
  host: string;
  ports: readonly number[];
}

/** Network of child processes. Enforced only by an isolation (L2); "none" cannot filter it. */
export interface ToolNetworkPolicy {
  mode: 'deny-all' | 'allowlist';
  /** Hosts reached through Blackbear's allowlist proxy. */
  allow: readonly ToolNetworkRule[];
  /** Ports of this machine's 127.0.0.1 passed into the isolation. */
  hostPorts: readonly number[];
  /** Hosts outside `allow`: refused, or asked once per host (ADR 0021 §3). */
  unlisted: 'deny' | 'ask';
}

export interface ExecutionPolicy {
  shell: 'disabled' | 'enabled';
  untrustedTools: 'disabled';
  /** Isolations the admin allows that this build can run here. */
  isolations: readonly Isolation[];
  /** The one in use: the user's choice if allowed, else the first allowed; null = none usable. */
  isolation: Isolation | null;
  /** WSL distribution to run in (default: WSL's default). */
  wslDistro?: string | undefined;
  sandbox: SandboxScope;
  network: ToolNetworkPolicy;
}

export interface ExecutionInput {
  admin: {
    shell: 'disabled' | 'enabled';
    isolation: readonly Isolation[];
    wslDistro?: string | undefined;
    sandbox: SandboxScope;
    network: ToolNetworkPolicy;
  } | null;
  user: {
    isolation?: Isolation | undefined;
    sandbox?: Partial<Omit<SandboxScope, 'readable'>> | undefined;
    network?: 'deny-all' | 'allowlist' | undefined;
    unlisted?: 'deny' | 'ask' | undefined;
  };
  platform: NodeJS.Platform;
}

export const EXECUTION_DISABLED: ExecutionPolicy = {
  shell: 'disabled',
  untrustedTools: 'disabled',
  isolations: [],
  isolation: null,
  sandbox: { writable: ['.'], gitWritable: false, showHome: false, readable: [] },
  network: { mode: 'deny-all', allow: [], hostPorts: [], unlisted: 'deny' },
};

function normalizeFolder(path: string): string {
  const parts = path
    .replaceAll('\\', '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.');
  return parts.join('/');
}

/** True when `inner` is `outer` or below it ("" is the workspace root). */
function within(inner: string, outer: string): boolean {
  return outer === '' || inner === outer || inner.startsWith(`${outer}/`);
}

/**
 * The admin settings are the ceiling; the user may only narrow them: pick
 * one of the allowed isolations, write to fewer folders, hide what the admin
 * shows, turn the network off. Anything wider is ignored with a note.
 */
export function resolveExecution(input: ExecutionInput, notes: PolicyNote[]): ExecutionPolicy {
  const { admin, user } = input;
  if (!admin || admin.shell !== 'enabled') {
    return {
      ...EXECUTION_DISABLED,
      ...(admin ? { network: admin.network, sandbox: admin.sandbox } : {}),
    };
  }
  const runnable = isolationsFor(input.platform);
  const isolations = runnable.filter((i) => admin.isolation.includes(i));
  let isolation = isolations[0] ?? null;
  if (user.isolation !== undefined) {
    if (isolations.includes(user.isolation)) isolation = user.isolation;
    else {
      notes.push({
        kind: 'user_rule_ignored',
        detail: `execution.isolation: ${user.isolation} (관리자 정책이 허용하지 않거나 이 PC에서 쓸 수 없음)`,
      });
    }
  }

  const adminFolders = admin.sandbox.writable.map(normalizeFolder);
  let writable = admin.sandbox.writable;
  if (user.sandbox?.writable !== undefined) {
    const kept = user.sandbox.writable.filter((w) =>
      adminFolders.some((a) => within(normalizeFolder(w), a)),
    );
    if (kept.length !== user.sandbox.writable.length) {
      notes.push({
        kind: 'user_rule_ignored',
        detail: 'execution.sandbox.writable: 관리자 범위 밖의 폴더는 무시했습니다',
      });
    }
    writable = kept;
  }
  const narrowFlag = (name: 'gitWritable' | 'showHome'): boolean => {
    const wanted = user.sandbox?.[name];
    if (wanted === true && !admin.sandbox[name]) {
      notes.push({
        kind: 'user_rule_ignored',
        detail: `execution.sandbox.${name}: 관리자 정책이 허용하지 않습니다`,
      });
    }
    return admin.sandbox[name] && wanted !== false;
  };

  return {
    shell: 'enabled',
    untrustedTools: 'disabled',
    isolations,
    isolation,
    ...(admin.wslDistro === undefined ? {} : { wslDistro: admin.wslDistro }),
    sandbox: {
      writable,
      gitWritable: narrowFlag('gitWritable'),
      showHome: narrowFlag('showHome'),
      readable: admin.sandbox.readable,
    },
    network: {
      ...admin.network,
      mode: user.network === 'deny-all' ? 'deny-all' : admin.network.mode,
      unlisted: narrowUnlisted(admin.network.unlisted, user.unlisted, notes),
    },
  };
}

/** The user may turn the admin's "ask" into "deny", never the other way. */
function narrowUnlisted(
  admin: 'deny' | 'ask',
  user: 'deny' | 'ask' | undefined,
  notes: PolicyNote[],
): 'deny' | 'ask' {
  if (user === 'ask' && admin === 'deny') {
    notes.push({
      kind: 'user_rule_ignored',
      detail: 'execution.unlisted: 관리자 정책이 목록 밖 주소를 거부합니다',
    });
  }
  return admin === 'ask' && user !== 'deny' ? 'ask' : 'deny';
}
