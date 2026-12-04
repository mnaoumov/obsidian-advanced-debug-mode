import { build } from '@mnaoumov/obsidian-dev-toolkit/bundlers/esbuild';
import { wrapCliTask } from '@mnaoumov/typescript-dev-toolkit/cli-utils';

import { ignoreListSources } from './ignore-list-sources.ts';

// TODO: Turn the mobile-load check back on once an obsidian-dev-toolkit release gives its sandbox `window` the
// `EventTarget` methods. Bundled `eruda` calls `window.addEventListener` at load, which a phone's `window` has.
await wrapCliTask(() => build({ ignoreListSources, shouldCheckMobileLoad: false }));
