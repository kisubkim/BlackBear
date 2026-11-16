// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { SYSTEM_CA_ENV, trustSystemCertificates } from '../src/trust.js';

function fakeTls(system: string[] | Error) {
  const set: string[][] = [];
  return {
    set,
    api: {
      getCACertificates: (type: string) => {
        if (type === 'system' && system instanceof Error) throw system;
        return type === 'system' ? (system as string[]) : ['bundled-a', 'shared'];
      },
      setDefaultCACertificates: (certs: string[]) => set.push(certs),
    },
  };
}

describe('system certificate store', () => {
  it('trusts the system store next to the bundled list, without duplicates', () => {
    const t = fakeTls(['shared', 'corp-root']);
    expect(trustSystemCertificates({}, t.api as never)).toBe(3);
    expect(t.set).toEqual([['bundled-a', 'shared', 'corp-root']]);
  });

  it('can be turned off, and leaves the list alone when the store cannot be read', () => {
    const off = fakeTls(['corp-root']);
    expect(trustSystemCertificates({ [SYSTEM_CA_ENV]: '0' }, off.api as never)).toBeNull();
    expect(off.set).toEqual([]);
    const broken = fakeTls(new Error('no store'));
    expect(trustSystemCertificates({}, broken.api as never)).toBeNull();
    expect(broken.set).toEqual([]);
    // An older Node.js without the API: nothing happens.
    expect(trustSystemCertificates({}, {} as never)).toBeNull();
  });
});
