// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Types for auth.mjs (used by its tests).
export const USER_NAME: RegExp;
export const MIN_PASSWORD: number;
export function hashPassword(password: string): Promise<string>;
export function verifyPassword(password: string, stored: string): Promise<boolean>;
export function readUsers(file: string): { users: { name: string; hash: string }[] };
export function setUser(
  file: string,
  name: string,
  password: string,
  now?: Date,
): Promise<'added' | 'changed'>;
export function removeUser(file: string, name: string): void;
export function checkLogin(file: string, name: string, password: unknown): Promise<boolean>;
export class Sessions {
  constructor(options?: { idleMs?: number; maxMs?: number });
  create(user: string, now?: number): string;
  get(token: string | undefined, now?: number): { user: string } | null;
  destroy(token: string | undefined): void;
}
export class Throttle {
  constructor(options?: { limit?: number; windowMs?: number; blockMs?: number });
  blocked(key: string, now?: number): boolean;
  fail(key: string, now?: number): void;
  clear(key: string): void;
}
