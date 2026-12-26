import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

const noIo = {
  'no-restricted-globals': ['error', 'fetch', 'process', 'setTimeout', 'setInterval', 'WebSocket'],
  'no-restricted-syntax': [
    'error',
    { selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']", message: 'core/ has no clock: pass time in (N5).' },
    { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: 'core/ has no clock: pass time in (N5).' },
    { selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']", message: 'core/ is deterministic (N5).' },
  ],
  'no-restricted-imports': ['error', { patterns: ['node:*', '../engine/*', '../brokers/*', '../server/*', '../ai/*'] }],
};

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'test-results/**', 'playwright-report/**', 'data/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['web/vite.config.ts'] }, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  { files: ['core/**/*.ts'], rules: noIo },
  { files: ['web/src/**/*.{ts,tsx}'], plugins: { 'react-hooks': reactHooks }, rules: { ...reactHooks.configs.recommended.rules } },
);
