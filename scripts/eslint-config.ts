import type { Linter } from 'eslint';

import { defineEslintConfigs } from '@mnaoumov/obsidian-dev-toolkit/linters/eslint-config';
import { defineConfig } from 'eslint/config';

export const configs: Linter.Config[] = defineEslintConfigs({
  customConfigs(context) {
    return defineConfig([
      {
        rules: {
          'obsidianmd/ui/sentence-case': [
            'error',
            {
              brands: ['Error']
            }
          ]
        }
      },
      // A function that can return "no value" returns `T | null`; the shared config leaves this rule off until its
      // Consumers migrate.
      {
        files: context.allFiles(),
        rules: {
          'typescript-dev-toolkit/no-undefined-return-type': 'error'
        }
      },
      {
        files: ['src/**/*-desktop-component.ts'],
        rules: {
          // These components execute only on desktop (guarded by Platform.isDesktop) and deliberately import Node.js built-ins; the rule cannot be disabled inline.
          'obsidianmd/no-nodejs-modules': 'off'
        }
      }
    ]);
  }
});
