/** Parse setup and restore options before resolving any client paths. */
export function parseClientFlags(argv, switches, valueFlags) {
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = eq < 0 ? arg : arg.slice(0, eq);
    if (switches.includes(arg)) {
      flags.set(arg, true);
      continue;
    }
    if (!valueFlags.includes(name)) throw new Error('Unexpected argument: ' + arg);
    const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
    if (!value?.trim() || (eq < 0 && value.startsWith('-'))) throw new Error('Missing value for ' + name);
    if ((name === '--only' || name === '--clients') && value.split(',').some(id => !id.trim())) {
      throw new Error('Empty client ID in ' + name);
    }
    flags.set(name, value);
  }
  return flags;
}
