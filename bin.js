#!/usr/bin/env node

import { cwd, env, exit } from "node:process";
// import { createReadStream, createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { program } from 'commander';
import { setupAndRun } from "./lib/engine.js";
import { addCredentials, generateGoogleToken, regenerateGoogleToken } from "./lib/credentials.js";
import { readSecret } from "./lib/read-secret.js";
import makeRel from './lib/rel.js';
import chalk from 'chalk';

const rel = makeRel(import.meta.url);
const { version } = JSON.parse(await readFile(rel('./package.json')));

program
  .name('nemik')
  .description('All-purpose document generation')
  .version(version)
;

// credentials management
const credentials = program.command('credentials');
// Secrets are prompted for (or read from stdin when piped), never given as arguments.
credentials
  .command('set')
  .description('store a password; you are asked for it, or it is read from stdin')
  .argument('<service>', 'the key for which these credentials are for')
  .argument('<account>')
  .action(async (service, account) => {
    await addCredentials(service, account, await readSecret('password'));
  })
;
credentials
  .command('gdoc')
  .description('store a Google OAuth client; you are asked for its secret, or it is read from stdin')
  .argument('<service>', 'the key for which these credentials are for')
  .argument('<clientId>', 'the Google client ID')
  .action(async (service, clientId) => {
    await generateGoogleToken(service, clientId, await readSecret('Google client secret'));
  })
;
credentials
  .command('refresh-gdoc')
  .description('force a new Google authorisation (normally happens on its own when needed)')
  .argument('<service>', 'the key for which these credentials are for')
  .action(async (service) => {
    await regenerateGoogleToken(service);
  })
;

// watch
program
  .command('watch')
  .action(async () => {
    await setupAndRun(cwd(), { watch: true });
  })
;

// run
program
  .command('run')
  .option('--cache', 'use saved value if available')
  .action(async ({ cache }) => {
    await setupAndRun(cwd(), { watch: false, cache });
  })
;

// Errors are shown as messages; set NEMIK_DEBUG for the full stack.
try {
  await program.parseAsync();
}
catch (err) {
  console.error(chalk.bold.red('[ERROR]'), env.NEMIK_DEBUG ? err : err.message);
  exit(1);
}

// function die (str) {
//   console.error(`Error: ${str}`);
//   exit(1);
// }
