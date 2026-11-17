// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export const COPYRIGHT_HEADER = [
  '// Copyright (c) 2026 Kisub Kim. All Rights Reserved.',
  '// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary',
];

/** Requires the proprietary copyright header at the top of every source file (after a shebang). */
const copyrightHeaderRule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    schema: [],
    messages: { missing: '파일 맨 위에 저작권 헤더가 필요합니다 (docs/LICENSING_STRATEGY.md §1).' },
  },
  create(context) {
    return {
      Program(node) {
        const text = context.sourceCode.text;
        const offset = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0;
        const body = text.slice(offset).replace(/\r\n/g, '\n');
        if (body.startsWith(`${COPYRIGHT_HEADER.join('\n')}\n`)) return;
        context.report({
          node,
          loc: { line: 1, column: 0 },
          messageId: 'missing',
          fix: (fixer) =>
            fixer.insertTextBeforeRange([offset, offset], `${COPYRIGHT_HEADER.join('\n')}\n\n`),
        });
      },
    };
  },
};

const UI_LIBS = ['ink', 'ink-*', 'react', 'react/*'];

/**
 * Package dependency direction (docs/ARCHITECTURE.md §2.1). Each entry lists
 * what a package's *source* must not import. Relative imports that reach into
 * another package's folder are blocked for every package.
 */
// Layers from the bottom up; a package may only import packages listed *before* it.
// FORBIDDEN_EXTRA removes lower layers that must stay independent: providers only
// receive an endpoint guard function and never import the policy engine.
const LAYERS = [
  'shared',
  'telemetry',
  'policy',
  'providers',
  'tools',
  'session',
  'core',
  'engine',
  'tui',
  'cli',
];
const FORBIDDEN_EXTRA = {
  providers: ['policy'],
  // Storage only: retention and persistence decisions are passed in by the caller.
  session: ['telemetry', 'policy', 'tools'],
};

const BOUNDARIES = Object.fromEntries(
  LAYERS.map((pkg, i) => {
    const above = LAYERS.slice(i + 1).map((p) => `@blackbear/${p}`);
    const extra = (FORBIDDEN_EXTRA[pkg] ?? []).map((p) => `@blackbear/${p}`);
    const ui = ['tui', 'cli'].includes(pkg) ? [] : UI_LIBS;
    return [pkg, [...above, ...extra, '@blackbear/compliance', ...ui]];
  }),
);

const crossPackageRelative = {
  regex: `^(\\.\\./)+(?:packages/|tools/)?(${[...LAYERS, 'compliance'].join('|')})/`,
  message: '다른 패키지는 상대 경로가 아니라 @blackbear/* 패키지 이름으로 import하세요.',
};

const boundaryConfigs = Object.entries(BOUNDARIES).map(([pkg, banned]) => ({
  files: [`packages/${pkg}/src/**/*.{ts,tsx}`],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: banned,
            message: `packages/${pkg}에서 금지된 의존 방향입니다 (docs/ARCHITECTURE.md §2.1).`,
          },
          crossPackageRelative,
        ],
      },
    ],
  },
}));

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    plugins: { blackbear: { rules: { 'copyright-header': copyrightHeaderRule } } },
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly' },
    },
    rules: {
      'blackbear/copyright-header': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-console': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      // Processes are started only by the command runner (ADR 0006), nowhere else.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration[source.value=/^(node:)?child_process$/]',
          message: '프로세스 실행은 packages/tools/src/exec/에서만 합니다 (ADR 0006).',
        },
      ],
    },
  },
  {
    files: ['packages/tools/src/exec/**', '**/test/**', 'tools/**'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  ...boundaryConfigs,
  {
    files: ['tools/compliance/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@blackbear/*'],
              message: '컴플라이언스 도구는 제품 패키지에 의존하지 않습니다.',
            },
          ],
        },
      ],
    },
  },
  // VS Code extension (ADR 0018): talks to the installed Blackbear only over the
  // editor protocol, so it imports no product package. Its one process is that
  // Blackbear (`serve --stdio`, started without a shell); model commands still
  // run only inside Blackbear's command runner.
  {
    files: ['extensions/vscode/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@blackbear/*', '../../../packages/*'],
              message:
                '확장은 흑곰 패키지를 가져오지 않고 편집기 연동 프로토콜로만 통신합니다 (ADR 0018).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['extensions/vscode/media/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { window: 'readonly', document: 'readonly', acquireVsCodeApi: 'readonly' },
    },
  },
  {
    // The server console's pages (ES modules in the browser).
    files: ['tools/server/console/public/**/*.js'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        location: 'readonly',
        navigator: 'readonly',
        fetch: 'readonly',
        crypto: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        TextEncoder: 'readonly',
        URL: 'readonly',
        Blob: 'readonly',
        Node: 'readonly',
        confirm: 'readonly',
        setTimeout: 'readonly',
        setInterval: 'readonly',
      },
    },
  },
  {
    files: ['packages/*/test/**', 'tools/*/test/**', 'extensions/*/test/**'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
);
