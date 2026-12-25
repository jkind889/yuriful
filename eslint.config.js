import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

// `npm run lint` keeps its results in .vite/eslint and reuses them for files whose content is unchanged.
// ESLint discards them when this config changes. npm's record of what is installed is part of the config so
// that updating a plugin or parser discards them too: eslint-plugin-react-hooks reports the wrong version of
// itself, and package-lock.json changes before `npm ci` has installed anything.
const installed = createHash('sha256').update(readFileSync(new URL('node_modules/.package-lock.json', import.meta.url))).digest('hex')

export default tseslint.config(
  { ignores: ['dist', '.qa', '.vite', 'node_modules', 'test-results', 'playwright-report', 'blob-report'] },
  { settings: { installed } },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.browser, ...globals.node } },
  },
  {
    // The app runs in the tab, and the code it shares with the server (src/model, src/persistence) runs in both:
    // neither may reach for Node or for the server's own files. Tests and test harnesses run in Node.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/*.testkit.ts', 'src/**/testing/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'Code in src/ runs in the tab; Node belongs in server/.' },
            { group: ['**/server/*'], message: 'The tab talks to the server through src/persistence/httpBoardStore.ts.' },
          ],
        },
      ],
    },
  },
)
