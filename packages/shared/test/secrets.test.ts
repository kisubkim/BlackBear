// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { REDACTED, maskSecrets } from '@blackbear/shared';

describe('maskSecrets', () => {
  it('masks known token formats and private keys', () => {
    const input = [
      'aws = AKIAABCDEFGHIJKLMNOP',
      'gh: ghp_abcdefghijklmnopqrstuvwxyz0123',
      'slack xoxb-1234567890-abcdefghij',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----',
      'url https://deploy:hunter2secret@git.corp.local/repo.git',
    ].join('\n');
    const { text, count } = maskSecrets(input);
    expect(count).toBe(5);
    expect(text).not.toMatch(/AKIA|ghp_|xoxb-|b3BlbnNz|hunter2/);
    expect(text).toContain(`https://deploy:${REDACTED}@git.corp.local`);
  });

  it('masks secret-named assignments in env, ini, yaml and code', () => {
    const { text, count } = maskSecrets(
      [
        'DB_PASSWORD=s3cr3tValue!',
        'api_key: "abcdef123456"',
        "const clientSecret = 'xyz987654321';",
      ].join('\n'),
    );
    expect(count).toBe(3);
    expect(text).toBe(
      [
        `DB_PASSWORD=${REDACTED}`,
        `api_key: "${REDACTED}"`,
        `const clientSecret = '${REDACTED}';`,
      ].join('\n'),
    );
  });

  it('leaves code that only mentions secrets readable', () => {
    const code = [
      'password: string;',
      'const password = getPassword();',
      'apiKey: process.env.API_KEY,',
      'token = config.auth.token',
      'PASSWORD=${DB_PASSWORD}',
      'secret: boolean',
    ].join('\n');
    expect(maskSecrets(code)).toEqual({ text: code, count: 0 });
  });
});
