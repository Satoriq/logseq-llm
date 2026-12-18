import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const GENERATED_PATHS = [
  '**/node_modules/**',
  'plugin/build/**',
  'plugin/bridge/**',
  'plugin/core/**',
  'plugin/release/**',
  'plugin/test-results/**',
  'plugin/playwright-report/**',
  'voice/.build/**',
  'voice/build/**',
];

const TYPESCRIPT_FILES = ['**/*.{ts,cts,mts}'];
const TYPE_AWARE_FILES = ['bridge/{bin,src,test}/**/*.ts', 'core/src/**/*.ts', 'plugin/src/**/*.ts'];
const TEST_FILES = ['bridge/test/**/*.ts', 'core/test/**/*.ts', 'plugin/test/**/*.ts'];

const SIZE_RULES = {
  complexity: ['error', 10],
  'max-depth': ['error', 3],
  'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: false }],
  'max-lines-per-function': ['error', { max: 50, skipBlankLines: true, skipComments: false, IIFEs: false }],
  'max-params': ['error', 3],
};

const RAW_LITERAL_RESTRICTIONS = [
  {
    selector: 'Literal[value=/lsai-/]',
    message: 'Move Logseq AI CSS classes and hooks into the feature constants file.',
  },
  {
    selector: 'Property[key.name=/^(text|title|label)$/] > Literal',
    message: 'Move user-facing text into the feature text catalog.',
  },
  {
    selector: 'AssignmentExpression[left.property.name="textContent"] > Literal',
    message: 'Move user-facing text into the feature text catalog.',
  },
  {
    selector: ':function Literal[regex]',
    message: 'Move this regex into a named module-level constant.',
  },
];

// `Identifier` leaves out private methods such as `this.#createElement()`, which call the toolkit themselves.
const RAW_DOM_RESTRICTIONS = [
  {
    selector: 'CallExpression[callee.property.type="Identifier"][callee.property.name=/^createElement(NS)?$/]',
    message: 'Use createElement or createSvgElement from plugin/src/shared/dom/.',
  },
  {
    selector: 'CallExpression[callee.property.type="Identifier"][callee.property.name=/^(set|remove)Attribute$/]',
    message: 'Use setAttributes from plugin/src/shared/dom/element.ts, or the attributes option when creating.',
  },
  {
    selector: 'AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]',
    message: 'Never write HTML strings to the page. Build elements with the DOM toolkit.',
  },
  {
    selector: 'CallExpression[callee.property.name="insertAdjacentHTML"]',
    message: 'Never write HTML strings to the page. Build elements with the DOM toolkit.',
  },
];

// Names chosen by other software that are neither snake_case nor in need of quotes: HTTP headers, environment
// variables and transformers.js exports. Our own names never belong here; rename them instead.
const EXTERNAL_PROPERTY_NAMES = [
  'Accept',
  'Allow',
  'Authorization',
  'Connection',
  'Vary',
  'DISABLE_AUTOUPDATER',
  'LANG',
  'LOGSEQ_AI_DATA_DIR',
  'LOGSEQ_AI_MCP_TOKEN',
  'PATH',
  'AutoProcessor',
  'AutoTokenizer',
  'InterruptableStoppingCriteria',
  'Qwen3_5ForConditionalGeneration',
  'RawImage',
  'TextStreamer',
  'experimental_useCrossOriginStorage',
];

const PROPERTY_SELECTORS = ['objectLiteralProperty', 'objectLiteralMethod', 'typeProperty', 'typeMethod'];

const PRODUCTION_RULES = {
  ...SIZE_RULES,
  curly: ['error', 'multi-line'],
  eqeqeq: ['error', 'always'],
  'id-denylist': [
    'error',
    'h',
    'el',
    'els',
    'e',
    'err',
    'ctx',
    'deps',
    'cb',
    'fn',
    'opts',
    'res',
    'req',
    'tmp',
    'val',
    'obj',
    'arr',
    'idx',
    'next',
    'strip',
  ],
  'no-else-return': 'error',
  'no-empty': ['error', { allowEmptyCatch: false }],
  'no-nested-ternary': 'error',
  'no-param-reassign': ['error', { props: true }],
  'no-restricted-syntax': ['error', ...RAW_LITERAL_RESTRICTIONS],
  'no-shadow': 'off',
  'object-shorthand': ['error', 'properties'],
  // Deprecated in ESLint core and removed in v11; `@stylistic/eslint-plugin` has the same rule.
  'padding-line-between-statements': [
    'error',
    // The last matching entry wins: one-line guards may stay together, then need a blank line after them.
    { blankLine: 'always', prev: 'if', next: '*' },
    { blankLine: 'any', prev: 'if', next: 'if' },
    { blankLine: 'always', prev: '*', next: 'multiline-block-like' },
    { blankLine: 'always', prev: 'multiline-block-like', next: '*' },
    // Stacked labels (`case 'a':` above `case 'b':`) must stay together, or `no-fallthrough` reports them.
    { blankLine: 'any', prev: 'case', next: ['case', 'default'] },
  ],
  'prefer-const': 'error',
  'prefer-template': 'error',
};

const TYPE_AWARE_RULES = {
  '@typescript-eslint/consistent-type-imports': [
    'error',
    { fixStyle: 'separate-type-imports', prefer: 'type-imports' },
  ],
  '@typescript-eslint/naming-convention': [
    'error',
    { selector: 'default', format: ['camelCase'], leadingUnderscore: 'allow' },
    { selector: 'typeLike', format: ['PascalCase'] },
    {
      selector: 'variable',
      modifiers: ['const'],
      format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
      leadingUnderscore: 'allow',
    },
    // Provider APIs and the model-facing tool schemas use snake_case fields, which must be sent exactly as they are.
    { selector: PROPERTY_SELECTORS, format: ['camelCase', 'snake_case'], leadingUnderscore: 'allow' },
    // Header names, CLI commands and flags, MIME types and key symbols can only be written in quotes.
    { selector: PROPERTY_SELECTORS, modifiers: ['requiresQuotes'], format: null },
    {
      selector: PROPERTY_SELECTORS,
      filter: { regex: `^(${EXTERNAL_PROPERTY_NAMES.join('|')})$`, match: true },
      format: null,
    },
  ],
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-magic-numbers': [
    'error',
    {
      ignore: [-1, 0, 1, 2],
      ignoreEnums: true,
      ignoreNumericLiteralTypes: true,
      ignoreReadonlyClassProperties: true,
      ignoreTypeIndexes: true,
    },
  ],
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/no-non-null-assertion': 'error',
  '@typescript-eslint/no-shadow': 'error',
  // This recommended rule removed required runtime-validation casts during the initial baseline.
  '@typescript-eslint/no-unnecessary-type-assertion': 'off',
  '@typescript-eslint/prefer-nullish-coalescing': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
};

export default defineConfig(
  globalIgnores(GENERATED_PATHS),
  // Tests are not linted until the last refactoring step (docs/REFACTORING-PLAN.md, section 9): remove this line,
  // run `npm run lint`, and fix what it reports. The TEST_FILES block below keeps the size rules off for tests.
  globalIgnores(TEST_FILES),
  {
    files: TYPESCRIPT_FILES,
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: PRODUCTION_RULES,
  },
  {
    files: TYPE_AWARE_FILES,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: TYPE_AWARE_RULES,
  },
  {
    files: ['core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'The shared core must remain browser-safe.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['plugin/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'document', message: 'Inject a Document dependency instead.' },
        { name: 'window', message: 'Inject a Window dependency instead.' },
      ],
      'no-restricted-syntax': ['error', ...RAW_LITERAL_RESTRICTIONS, ...RAW_DOM_RESTRICTIONS],
    },
  },
  {
    // The DOM toolkit is the one place that calls the browser's element and attribute methods.
    files: ['plugin/src/shared/dom/**/*.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...RAW_LITERAL_RESTRICTIONS],
    },
  },
  {
    files: ['**/*-constants.ts', 'plugin/src/shared/dom/state-classes.ts', 'plugin/src/shared/ui-text.ts'],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
  {
    // A constants file is where numbers get their names, including tables and sums such as 5 * 1024.
    files: ['**/*-constants.ts'],
    rules: {
      '@typescript-eslint/no-magic-numbers': 'off',
    },
  },
  {
    files: TEST_FILES,
    rules: {
      complexity: 'off',
      'max-depth': 'off',
      'max-lines': 'off',
      'max-lines-per-function': 'off',
      'max-params': 'off',
    },
  },
);
