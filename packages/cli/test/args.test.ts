// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import { describe, expect, it } from 'vitest';
import { parseCli } from '../src/args.js';

describe('parseCli', () => {
  it.each([
    [[], { name: 'interactive' }],
    [['--version'], { name: 'version' }],
    [['-v'], { name: 'version' }],
    [['version'], { name: 'version' }],
    [['--help'], { name: 'help' }],
    [['-h', 'doctor'], { name: 'help', topic: 'doctor' }],
    [['help', 'policy'], { name: 'help', topic: 'policy' }],
    [['doctor'], { name: 'doctor' }],
    [['model', 'list'], { name: 'model-list' }],
    [['config', 'show'], { name: 'config-show' }],
    [['policy', 'show'], { name: 'policy-show' }],
    [['ask', '안녕', '하세요'], { name: 'ask', prompt: '안녕 하세요' }],
    [['serve', '--stdio'], { name: 'serve' }],
    [['sessions', 'list'], { name: 'sessions-list' }],
    [['sessions', 'delete', 'abcd1234'], { name: 'sessions-delete', id: 'abcd1234' }],
    [['sessions', 'delete', '--all'], { name: 'sessions-delete' }],
  ])('%j -> %j', (argv, command) => {
    expect(parseCli(argv)).toMatchObject({ ok: true, command });
  });

  it('gives --version priority over commands and --help', () => {
    expect(parseCli(['doctor', '--help', '--version'])).toMatchObject({
      ok: true,
      command: { name: 'version' },
    });
  });

  it('parses global options anywhere on the line', () => {
    const result = parseCli([
      'model',
      '--mock',
      'list',
      '-m',
      'qwen',
      '--base-url',
      'http://h:1/v1',
      '--log-level',
      'debug',
      '--json',
      '-c',
      'x.json',
    ]);
    expect(result).toEqual({
      ok: true,
      command: { name: 'model-list' },
      options: {
        mock: true,
        json: true,
        model: 'qwen',
        baseUrl: 'http://h:1/v1',
        logLevel: 'debug',
        config: 'x.json',
        continueLatest: false,
        ephemeral: false,
        all: false,
        yes: false,
      },
    });
  });

  it.each([
    [['bogus'], '알 수 없는 명령'],
    [['model'], 'model 하위 명령이 필요'],
    [['model', 'remove'], '알 수 없는 model 하위 명령'],
    [['config'], 'config 하위 명령이 필요'],
    [['policy', 'edit'], '알 수 없는 policy 하위 명령'],
    [['doctor', 'extra'], '불필요한 인자'],
    [['ask'], '질문 텍스트가 필요'],
    [['serve'], '--stdio가 필요'],
    [['serve', 'tcp', '--stdio'], '불필요한 인자'],
    [['ask', '   '], '질문 텍스트가 필요'],
    [['--unknown'], '잘못된 옵션'],
    [['--model'], '잘못된 옵션'],
    [['--log-level', 'loud'], '--log-level 값이 올바르지 않습니다'],
    [['sessions'], 'sessions 하위 명령이 필요'],
    [['sessions', 'delete'], 'ID 또는 --all이 필요'],
    [['sessions', 'delete', 'ab12', '--all'], '함께 쓸 수 없습니다'],
    [['--resume', 'ab12', '--continue'], '--resume과 --continue'],
    [['--continue', '--ephemeral'], '--ephemeral은'],
  ])('rejects %j', (argv, message) => {
    const result = parseCli(argv);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });

  it('parses session options for interactive and ask', () => {
    expect(parseCli(['-r', 'ab12cd'])).toMatchObject({
      ok: true,
      command: { name: 'interactive' },
      options: { resume: 'ab12cd', continueLatest: false },
    });
    expect(parseCli(['ask', '--continue', 'hi'])).toMatchObject({
      ok: true,
      command: { name: 'ask', prompt: 'hi' },
      options: { continueLatest: true },
    });
    expect(parseCli(['--ephemeral'])).toMatchObject({ ok: true, options: { ephemeral: true } });
  });
});
