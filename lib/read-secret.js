import { stdin, stderr } from 'node:process';

// Secrets are never taken as command-line arguments: those end up in shell history and are
// visible to anything that can list processes. On a terminal we prompt with echo off;
// otherwise we read stdin, so that a secret can be piped in from a password manager.
export async function readSecret (label) {
  const secret = stdin.isTTY ? await promptHidden(`${label}: `) : await readPiped();
  if (!secret) throw new Error(`No ${label} given.`);
  return secret;
}

async function readPiped () {
  let data = '';
  stdin.setEncoding('utf8');
  for await (const chunk of stdin) data += chunk;
  return data.replace(/\r?\n$/, '');
}

function promptHidden (prompt) {
  return new Promise((resolve, reject) => {
    let secret = '';
    const finish = (settle, value) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write('\n');
      settle(value);
    };
    const onData = (chunk) => {
      // Arrow keys and the like arrive as escape sequences; they aren't part of the secret.
      if (chunk.startsWith('\u001b')) return;
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return finish(resolve, secret);
        if (ch === '\u0003') return finish(reject, new Error('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') secret = secret.slice(0, -1);
        else if (ch >= ' ') secret += ch;
      }
    };
    stderr.write(prompt);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}
