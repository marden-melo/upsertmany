import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig(globalIgnores(['dist', 'test/generated']), js.configs.recommended, {
  files: ['**/*.ts'],
  extends: [tseslint.configs.strict],
  rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
})
